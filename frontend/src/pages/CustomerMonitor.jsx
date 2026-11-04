import React, { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  Cable,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Edit3,
  ExternalLink,
  Eye,
  Layers,
  Link as LinkIcon,
  Loader2,
  Plus,
  Radio,
  RefreshCw,
  Router,
  Search,
  Server,
  Settings,
  ShieldAlert,
  Signal,
  Trash2,
  Unlink,
  UserCheck,
  UserPlus,
  Users,
  Wifi,
  WifiOff,
  X,
  Zap,
} from 'lucide-react'
import {
  addCustomer,
  addOlt,
  applySyncBindings,
  autoScanCustomers,
  checkAllOptical,
  checkCustomerOptical,
  deleteCustomer,
  deleteOlt,
  getCustomers,
  getCustomerStats,
  getOlts,
  getPppActive,
  getPppSecrets,
  getSyncPreview,
  scanOltOnus,
  testOltConnection,
  updateCustomer,
  updateOlt,
  getGenieAcsSettings,
  updateGenieAcsSettings,
  testGenieAcsConnection,
  getGenieAcsDevices,
  syncGenieAcsToCustomers,
} from '../api'
import { useLanguage } from '../context/LanguageContext'
import { useRouter } from '../context/RouterContext'

// Optical power color and tier badge helper
function getOpticalTier(rxPower) {
  if (rxPower === null || rxPower === undefined) {
    return {
      tier: 'unknown',
      label: 'Belum Dicek',
      badgeClass: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400 border-slate-200 dark:border-slate-700',
      barColor: 'bg-slate-400',
      percentage: 0,
    }
  }
  const val = Number(rxPower)
  if (val <= -35.0) {
    return {
      tier: 'los',
      label: 'LOS (Putus)',
      badgeClass: 'bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-400 border-rose-300 dark:border-rose-900',
      barColor: 'bg-rose-600',
      percentage: 5,
    }
  }
  if (val < -27.0) {
    return {
      tier: 'critical',
      label: 'Kritis (Jelek)',
      badgeClass: 'bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-400 border-red-300 dark:border-red-900',
      barColor: 'bg-red-500',
      percentage: Math.max(10, Math.min(35, 100 - (Math.abs(val) - 20) * 5)),
    }
  }
  if (val < -24.0) {
    return {
      tier: 'warning',
      label: 'Waspada (Tinggi)',
      badgeClass: 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300 border-amber-300 dark:border-amber-800',
      barColor: 'bg-amber-500',
      percentage: 60,
    }
  }
  if (val >= -14.0 && val <= 0) {
    return {
      tier: 'warning',
      label: 'Sinyal Terlalu Kuat',
      badgeClass: 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300 border-amber-300 dark:border-amber-800',
      barColor: 'bg-amber-500',
      percentage: 75,
    }
  }
  if (val > 0) {
    return {
      tier: 'critical',
      label: 'Anomali (+dBm)',
      badgeClass: 'bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-400 border-rose-300 dark:border-rose-900',
      barColor: 'bg-rose-500',
      percentage: 15,
    }
  }
  const pct = Math.round(100 - (Math.abs(val) - 14) * 5)
  return {
    tier: 'normal',
    label: 'Normal (Bagus)',
    badgeClass: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300 border-emerald-300 dark:border-emerald-800',
    barColor: 'bg-emerald-500',
    percentage: Math.max(70, Math.min(98, pct)),
  }
}

// Convert 16-hex GPON SN to standard vendor prefix (e.g. 48575443AC227AAC -> HWTCAC227AAC)
function formatGponSn(val) {
  if (!val || typeof val !== 'string') return val || ''
  const s = val.replace(/[^A-Za-z0-9]/g, '').toUpperCase()
  if (s.length === 16 && /^[0-9A-F]{16}$/i.test(s)) {
    try {
      const hexPrefix = s.slice(0, 8)
      let ascii = ''
      for (let i = 0; i < 8; i += 2) {
        ascii += String.fromCharCode(parseInt(hexPrefix.substr(i, 2), 16))
      }
      if (/^[A-Z0-9]{4}$/.test(ascii)) {
        return ascii + s.slice(8)
      }
    } catch (_) {}
  }
  return s
}

// ── Modals: GenieACS TR-069 Integration (Auto-Map SN <-> PPPoE) ──
function GenieAcsModal({ isOpen, onClose, onSyncComplete }) {
  const [loading, setLoading] = useState(false)
  const [testing, setTesting] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [testResult, setTestResult] = useState(null)
  const [syncResult, setSyncResult] = useState(null)
  const [devices, setDevices] = useState([])
  const [loadingDevices, setLoadingDevices] = useState(false)
  const [activeTab, setActiveTab] = useState('config') // 'config' | 'devices'
  const [deviceSearch, setDeviceSearch] = useState('')

  const [form, setForm] = useState({
    enabled: true,
    url: 'http://192.168.1.10:7557',
    auth_enabled: false,
    username: '',
    password: '',
    timeout_sec: 10,
  })

  useEffect(() => {
    if (isOpen) {
      setTestResult(null)
      setSyncResult(null)
      setLoading(true)
      getGenieAcsSettings()
        .then((data) => {
          if (data) {
            setForm({
              enabled: data.enabled !== undefined ? data.enabled : true,
              url: data.url || 'http://192.168.1.10:7557',
              auth_enabled: Boolean(data.auth_enabled),
              username: data.username || '',
              password: data.has_password ? '••••••••' : (data.password || ''),
              timeout_sec: data.timeout_sec || 10,
            })
            if (data.last_status === 'online') {
              setTestResult({
                success: true,
                message: `Status tersimpan: Online (${data.device_count || 0} perangkat terdeteksi di GenieACS)`,
              })
            }
          }
        })
        .catch((err) => console.error('Failed to load GenieACS settings:', err))
        .finally(() => setLoading(false))
    }
  }, [isOpen])

  const handleTest = async () => {
    setTesting(true)
    setTestResult(null)
    try {
      const res = await testGenieAcsConnection({
        url: form.url,
        auth_enabled: form.auth_enabled,
        username: form.username,
        password: form.password,
        timeout_sec: Number(form.timeout_sec) || 6,
      })
      setTestResult(res)
    } catch (err) {
      setTestResult({
        success: false,
        message: err.response?.data?.detail || err.message || 'Koneksi gagal',
      })
    } finally {
      setTesting(false)
    }
  }

  const handleSave = async (e) => {
    if (e) e.preventDefault()
    setLoading(true)
    try {
      await updateGenieAcsSettings({
        enabled: form.enabled,
        url: form.url,
        auth_enabled: form.auth_enabled,
        username: form.username,
        password: form.password,
        timeout_sec: Number(form.timeout_sec) || 10,
      })
      alert('Pengaturan GenieACS berhasil disimpan!')
    } catch (err) {
      alert(err.response?.data?.detail || err.message || 'Gagal menyimpan pengaturan')
    } finally {
      setLoading(false)
    }
  }

  const handleSyncNow = async () => {
    setSyncing(true)
    setSyncResult(null)
    try {
      await updateGenieAcsSettings({
        enabled: form.enabled,
        url: form.url,
        auth_enabled: form.auth_enabled,
        username: form.username,
        password: form.password,
        timeout_sec: Number(form.timeout_sec) || 10,
      })
      const res = await syncGenieAcsToCustomers()
      setSyncResult(res)
      if (onSyncComplete) onSyncComplete()
    } catch (err) {
      setSyncResult({
        success: false,
        message: err.response?.data?.detail || err.message || 'Gagal sinkronisasi data GenieACS',
      })
    } finally {
      setSyncing(false)
    }
  }

  const handleLoadDevices = async () => {
    setLoadingDevices(true)
    try {
      const res = await getGenieAcsDevices()
      setDevices(res.devices || [])
    } catch (err) {
      alert('Gagal mengambil daftar perangkat: ' + (err.response?.data?.detail || err.message))
    } finally {
      setLoadingDevices(false)
    }
  }

  const filteredDevices = useMemo(() => {
    if (!deviceSearch.trim()) return devices
    const q = deviceSearch.toLowerCase()
    return devices.filter(
      (d) =>
        formatGponSn(d.clean_sn || d.raw_sn)?.toLowerCase().includes(q) ||
        d.clean_sn?.toLowerCase().includes(q) ||
        d.raw_sn?.toLowerCase().includes(q) ||
        d.hex_sn?.toLowerCase().includes(q) ||
        d.pppoe_username?.toLowerCase().includes(q) ||
        d.model?.toLowerCase().includes(q) ||
        d.ip?.toLowerCase().includes(q)
    )
  }, [devices, deviceSearch])

  if (!isOpen) return null

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-sm animate-fade-in">
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-3xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between bg-slate-50/50 dark:bg-slate-800/40">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center border border-emerald-500/20">
              <Radio size={20} />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="font-bold text-base text-slate-800 dark:text-white">
                  Integrasi Server GenieACS (TR-069)
                </h3>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-900">
                  Auto-Map SN ↔ PPPoE
                </span>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Otomatis cocokkan Serial Number ONU OLT dengan akun PPPoE MikroTik via REST API GenieACS NBI.
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 p-1 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 transition"
          >
            <X size={18} />
          </button>
        </div>

        {/* Tabs */}
        <div className="flex border-b border-slate-200 dark:border-slate-800 px-6 gap-4 bg-white dark:bg-slate-900 text-xs font-semibold">
          <button
            onClick={() => setActiveTab('config')}
            className={`py-3 border-b-2 transition ${
              activeTab === 'config'
                ? 'border-emerald-500 text-emerald-600 dark:text-emerald-400'
                : 'border-transparent text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'
            }`}
          >
            Pengaturan & Koneksi API
          </button>
          <button
            onClick={() => {
              setActiveTab('devices')
              if (devices.length === 0) handleLoadDevices()
            }}
            className={`py-3 border-b-2 transition flex items-center gap-1.5 ${
              activeTab === 'devices'
                ? 'border-emerald-500 text-emerald-600 dark:text-emerald-400'
                : 'border-transparent text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'
            }`}
          >
            Preview CPE / Modem ({devices.length})
          </button>
        </div>

        {/* Modal Body */}
        <div className="p-6 overflow-y-auto space-y-5 flex-1">
          {activeTab === 'config' ? (
            <div className="space-y-4">
              {/* Info banner */}
              <div className="p-3.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 text-xs text-emerald-900 dark:text-emerald-200 space-y-1">
                <div className="font-semibold flex items-center gap-1.5">
                  <CheckCircle2 size={14} className="text-emerald-600 dark:text-emerald-400 shrink-0" />
                  Solusi 100% Otomatis: Tidak Perlu Rename Deskripsi di OLT!
                </div>
                <div className="text-[11px] text-emerald-700 dark:text-emerald-300/80 leading-relaxed">
                  GenieACS secara otomatis mengetahui <b>Serial Number (SN) modem</b> sekaligus <b>Username PPPoE WAN</b> dari parameter TR-069. Saat Auto Sync berjalan, dashboard langsung menautkan data OLT dan MikroTik tanpa Anda harus mengedit OLT secara manual.
                </div>
              </div>

              {/* Form */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="sm:col-span-2 flex items-center justify-between p-3 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700">
                  <div>
                    <div className="font-semibold text-xs text-slate-800 dark:text-white">
                      Status Integrasi GenieACS
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      Gunakan data GenieACS untuk auto-scan dan auto-sync
                    </div>
                  </div>
                  <label className="relative inline-flex items-center cursor-pointer">
                    <input
                      type="checkbox"
                      checked={form.enabled}
                      onChange={(e) => setForm({ ...form, enabled: e.target.checked })}
                      className="sr-only peer"
                    />
                    <div className="w-11 h-6 bg-slate-200 peer-focus:outline-none rounded-full peer dark:bg-slate-700 peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all dark:border-slate-600 peer-checked:bg-emerald-600"></div>
                  </label>
                </div>

                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    GenieACS NBI REST API URL <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="text"
                    value={form.url}
                    onChange={(e) => setForm({ ...form, url: e.target.value })}
                    placeholder="http://192.168.1.10:7557"
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs text-slate-800 dark:text-white focus:outline-none focus:border-emerald-500 font-mono"
                  />
                  <span className="text-[10px] text-slate-400 mt-1 block">
                    Gunakan port API NBI GenieACS (default: <b>7557</b>, bukan port UI 3000). Contoh: <code>http://192.168.1.10:7557</code>
                  </span>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Timeout Koneksi (detik)
                  </label>
                  <input
                    type="number"
                    value={form.timeout_sec}
                    onChange={(e) => setForm({ ...form, timeout_sec: e.target.value })}
                    min="3"
                    max="60"
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs text-slate-800 dark:text-white focus:outline-none focus:border-emerald-500"
                  />
                </div>

                <div className="flex items-center gap-2 pt-5">
                  <label className="flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={form.auth_enabled}
                      onChange={(e) => setForm({ ...form, auth_enabled: e.target.checked })}
                      className="rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                    />
                    Gunakan HTTP Basic Auth (Jika Diaktifkan)
                  </label>
                </div>

                {form.auth_enabled && (
                  <>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                        GenieACS Username
                      </label>
                      <input
                        type="text"
                        value={form.username}
                        onChange={(e) => setForm({ ...form, username: e.target.value })}
                        placeholder="admin"
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs text-slate-800 dark:text-white focus:outline-none focus:border-emerald-500"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                        GenieACS Password
                      </label>
                      <input
                        type="password"
                        value={form.password}
                        onChange={(e) => setForm({ ...form, password: e.target.value })}
                        placeholder="••••••••"
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs text-slate-800 dark:text-white focus:outline-none focus:border-emerald-500"
                      />
                    </div>
                  </>
                )}
              </div>

              {/* Test Connection Alert Result */}
              {testResult && (
                <div
                  className={`p-3 rounded-xl border text-xs flex items-start gap-2.5 ${
                    testResult.success
                      ? 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300 border-emerald-200 dark:border-emerald-900'
                      : 'bg-rose-50 text-rose-800 dark:bg-rose-950/40 dark:text-rose-300 border-rose-200 dark:border-rose-900'
                  }`}
                >
                  {testResult.success ? (
                    <CheckCircle2 size={16} className="text-emerald-600 shrink-0 mt-0.5" />
                  ) : (
                    <AlertCircle size={16} className="text-rose-600 shrink-0 mt-0.5" />
                  )}
                  <div className="flex-1">
                    <div className="font-semibold">{testResult.message}</div>
                    {testResult.latency_ms > 0 && (
                      <div className="text-[10px] opacity-80 mt-0.5 font-mono">
                        Latency: {testResult.latency_ms} ms • Terdeteksi: {testResult.device_count || 0} perangkat
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Sync Result Alert */}
              {syncResult && (
                <div
                  className={`p-3 rounded-xl border text-xs flex items-start gap-2.5 ${
                    syncResult.success
                      ? 'bg-blue-50 text-blue-800 dark:bg-blue-950/40 dark:text-blue-300 border-blue-200 dark:border-blue-900'
                      : 'bg-amber-50 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300 border-amber-200 dark:border-amber-900'
                  }`}
                >
                  <Zap size={16} className="text-blue-600 shrink-0 mt-0.5" />
                  <div>
                    <div className="font-semibold">{syncResult.message}</div>
                    {syncResult.updated_count !== undefined && (
                      <div className="text-[11px] opacity-90 mt-0.5">
                        Diperbarui: <b>{syncResult.updated_count}</b> pelanggan dari total{' '}
                        <b>{syncResult.total_customers}</b> pelanggan di database.
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          ) : (
            /* Devices Preview Tab */
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="relative flex-1">
                  <Search size={14} className="absolute left-3 top-2.5 text-slate-400" />
                  <input
                    type="text"
                    value={deviceSearch}
                    onChange={(e) => setDeviceSearch(e.target.value)}
                    placeholder="Cari SN, Username PPPoE, Model, atau IP..."
                    className="w-full pl-8 pr-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs text-slate-800 dark:text-white"
                  />
                </div>
                <button
                  onClick={handleLoadDevices}
                  disabled={loadingDevices}
                  className="px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 text-xs font-semibold flex items-center gap-1.5 transition"
                >
                  <RefreshCw size={12} className={loadingDevices ? 'animate-spin' : ''} />
                  Muat Ulang
                </button>
              </div>

              <div className="border border-slate-200 dark:border-slate-700 rounded-xl overflow-hidden max-h-80 overflow-y-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-800/80 text-slate-500 font-semibold border-b border-slate-200 dark:border-slate-700 sticky top-0">
                    <tr>
                      <th className="p-2.5">Serial Number (SN)</th>
                      <th className="p-2.5">Username PPPoE (TR-069)</th>
                      <th className="p-2.5">Model / Vendor</th>
                      <th className="p-2.5">IP Modem</th>
                      <th className="p-2.5">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-slate-700 dark:text-slate-300 font-mono text-[11px]">
                    {loadingDevices ? (
                      <tr>
                        <td colSpan={5} className="p-6 text-center text-slate-400 font-sans">
                          <Loader2 size={18} className="animate-spin inline-block mr-2" />
                          Mengambil data modem dari GenieACS API...
                        </td>
                      </tr>
                    ) : filteredDevices.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="p-6 text-center text-slate-400 font-sans">
                          {devices.length === 0
                            ? 'Belum ada data perangkat yang dimuat. Klik tombol Muat Ulang.'
                            : 'Tidak ada perangkat yang cocok dengan pencarian.'}
                        </td>
                      </tr>
                    ) : (
                      filteredDevices.map((d, i) => (
                        <tr key={d.id || i} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                          <td className="p-2.5 font-bold text-slate-900 dark:text-white" title={d.hex_sn || d.raw_sn || ''}>
                            {formatGponSn(d.clean_sn || (d.raw_sn && !d.raw_sn.startsWith('{') ? d.raw_sn : (d.id?.split('-')?.pop() || d.id)))}
                          </td>
                          <td className="p-2.5 font-sans">
                            {d.pppoe_username && !d.pppoe_username.startsWith('{') ? (
                              <span className="font-mono font-semibold px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20">
                                {d.pppoe_username}
                              </span>
                            ) : (
                              <span className="text-slate-400 italic">Tidak ada PPPoE</span>
                            )}
                          </td>
                          <td className="p-2.5 font-sans text-slate-500">
                            {d.manufacturer && !d.manufacturer.startsWith('{') ? `${d.manufacturer} ` : ''}
                            {d.model && !d.model.startsWith('{') ? d.model : 'ONU'}
                          </td>
                          <td className="p-2.5 text-slate-500">{d.ip || '-'}</td>
                          <td className="p-2.5 font-sans">
                            <span className="inline-flex items-center gap-1 text-[10px] text-emerald-600 dark:text-emerald-400 font-medium">
                              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                              Terhubung
                            </span>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3 bg-slate-50/50 dark:bg-slate-800/40">
          <div className="flex items-center gap-2">
            <button
              onClick={handleTest}
              disabled={testing || !form.url}
              className="px-3.5 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:border-emerald-500 text-slate-700 dark:text-slate-200 rounded-xl text-xs font-semibold flex items-center gap-1.5 shadow-sm transition disabled:opacity-50"
            >
              {testing ? <Loader2 size={13} className="animate-spin text-emerald-500" /> : <RefreshCw size={13} className="text-emerald-500" />}
              Tes Koneksi
            </button>

            <button
              onClick={handleSyncNow}
              disabled={syncing || !form.url}
              className="px-3.5 py-2 bg-blue-50 hover:bg-blue-100 dark:bg-blue-950/50 dark:hover:bg-blue-900/60 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-900 rounded-xl text-xs font-semibold flex items-center gap-1.5 shadow-sm transition disabled:opacity-50"
              title="Tarik data modem GenieACS dan cocokkan langsung ke daftar pelanggan"
            >
              {syncing ? <Loader2 size={13} className="animate-spin text-blue-600" /> : <Zap size={13} className="text-blue-600" />}
              Tarik & Sync Pelanggan
            </button>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={onClose}
              className="px-4 py-2 border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 rounded-xl text-xs font-semibold transition"
            >
              Tutup
            </button>
            <button
              onClick={handleSave}
              disabled={loading}
              className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-semibold flex items-center gap-1.5 shadow-md shadow-emerald-600/20 transition disabled:opacity-50"
            >
              {loading && <Loader2 size={13} className="animate-spin" />}
              Simpan Pengaturan
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  )
}

// ── Modals: 1. Manage OLTs (Add / Edit / SNMP Test / Scan) ──
function OltManagementModal({ isOpen, onClose, olts, onReload, routers = [], activeRouterId = null }) {
  const [activeTab, setActiveTab] = useState('list') // 'list' | 'add'
  const [testingId, setTestingId] = useState(null)
  const [testResult, setTestResult] = useState(null)
  const [editingOltId, setEditingOltId] = useState(null)
  const [form, setForm] = useState({
    name: '',
    router_id: activeRouterId ? Number(activeRouterId) : (routers?.[0]?.id || null),
    brand: 'cdata',
    host: '192.168.10.1',
    snmp_port: 161,
    snmp_community: 'public',
    telnet_port: 23,
    telnet_user: 'admin',
    telnet_pass: 'admin',
    pon_ports_count: 4,
    description: '',
  })
  const [submitting, setSubmitting] = useState(false)
  const [scanResult, setScanResult] = useState(null)
  const [scanningId, setScanningId] = useState(null)
  const [importingId, setImportingId] = useState(null)

  useEffect(() => {
    if (!isOpen) return
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', handleKeyDown)
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.removeEventListener('keydown', handleKeyDown)
      document.body.style.overflow = prev
    }
  }, [isOpen, onClose])

  if (!isOpen) return null

  const handleEdit = (olt) => {
    setEditingOltId(olt.id)
    setForm({
      name: olt.name || '',
      router_id: olt.router_id || activeRouterId || (routers?.[0]?.id || null),
      brand: olt.brand || 'cdata',
      host: olt.host || '192.168.10.1',
      snmp_port: olt.snmp_port || 161,
      snmp_community: olt.snmp_community || 'public',
      telnet_port: olt.telnet_port || 23,
      telnet_user: olt.telnet_user || 'admin',
      telnet_pass: olt.telnet_pass || 'admin',
      pon_ports_count: olt.pon_ports_count || 4,
      description: olt.description || '',
    })
    setActiveTab('add')
  }

  const handleTest = async (id) => {
    setTestingId(id)
    setTestResult(null)
    try {
      const res = await testOltConnection(id)
      setTestResult({ id, ...res })
    } catch (e) {
      setTestResult({ id, reachable: false, details: e.message })
    } finally {
      setTestingId(null)
    }
  }

  const handleScan = async (id) => {
    setScanningId(id)
    setScanResult(null)
    try {
      const res = await scanOltOnus(id)
      const items = Array.isArray(res) ? res : res.items || []
      const breakdown = res.port_breakdown || {}
      setScanResult({ id, items, breakdown, source: res.source })
    } catch (e) {
      alert('Gagal scan OLT: ' + (e?.response?.data?.detail || e.message))
    } finally {
      setScanningId(null)
    }
  }

  const handleDelete = async (id, name) => {
    if (!window.confirm(`Hapus konfigurasi OLT "${name}" beserta seluruh data ONU terdaftarnya?`)) return
    try {
      await deleteOlt(id)
      if (scanResult?.id === id) setScanResult(null)
      onReload()
    } catch (e) {
      alert('Gagal menghapus OLT: ' + (e?.response?.data?.detail || e.message))
    }
  }

  const handleSubmit = async (e) => {
    e.preventDefault()
    setSubmitting(true)
    try {
      const payload = {
        ...form,
        router_id: form.router_id ? Number(form.router_id) : (activeRouterId ? Number(activeRouterId) : null),
        snmp_port: Number(form.snmp_port) || 161,
        pon_ports_count: Number(form.pon_ports_count) || 4,
        telnet_port: Number(form.telnet_port) || 23,
      }
      if (editingOltId) {
        await updateOlt(editingOltId, payload)
        alert('OLT berhasil diperbarui!')
      } else {
        await addOlt(payload)
        alert('OLT berhasil ditambahkan via SNMP!')
      }
      setEditingOltId(null)
      setForm({
        name: '',
        router_id: activeRouterId ? Number(activeRouterId) : (routers?.[0]?.id || null),
        brand: 'cdata',
        host: '192.168.10.1',
        snmp_port: 161,
        snmp_community: 'public',
        telnet_port: 23,
        telnet_user: 'admin',
        telnet_pass: 'admin',
        pon_ports_count: 4,
        description: '',
      })
      setActiveTab('list')
      onReload()
    } catch (e) {
      alert(`Gagal ${editingOltId ? 'memperbarui' : 'menambahkan'} OLT: ` + e.message)
    } finally {
      setSubmitting(false)
    }
  }

  return createPortal(
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center p-4 animate-in fade-in duration-200"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        className="fixed inset-0 bg-slate-900/60 dark:bg-black/75 backdrop-blur-md transition-opacity"
        onClick={onClose}
        aria-hidden="true"
      />
      <div className="relative bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 rounded-2xl shadow-2xl w-full max-w-2xl p-6 z-10 max-h-[90vh] overflow-y-auto animate-in zoom-in-95 duration-200">
        <div className="flex items-center justify-between pb-4 border-b border-slate-100 dark:border-slate-800 mb-4">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-violet-100 dark:bg-violet-950/60 text-violet-600 dark:text-violet-400 flex items-center justify-center font-bold">
              <Server size={19} />
            </div>
            <div>
              <h2 className="text-lg font-bold text-slate-800 dark:text-white">
                Kelola OLT (Optical Line Terminal)
              </h2>
              <p className="text-xs text-slate-400 dark:text-slate-500">
                Langkah 1: Tambah & kelola koneksi OLT via protokol SNMP v2c (Port 161 UDP)
              </p>
            </div>
          </div>
          <button onClick={onClose} className="p-1 text-slate-400 hover:text-slate-600">
            <X size={20} />
          </button>
        </div>

        {/* Tab Switcher */}
        <div className="flex gap-2 p-1 bg-slate-100 dark:bg-slate-800/60 rounded-xl mb-4 text-xs font-semibold">
          <button
            onClick={() => setActiveTab('list')}
            className={`flex-1 py-1.5 rounded-lg transition ${
              activeTab === 'list'
                ? 'bg-white dark:bg-slate-900 text-violet-600 dark:text-violet-400 shadow-sm'
                : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
            }`}
          >
            Daftar OLT ({olts.length})
          </button>
          <button
            onClick={() => {
              setEditingOltId(null)
              setForm({
                name: '',
                router_id: activeRouterId ? Number(activeRouterId) : (routers?.[0]?.id || null),
                brand: 'cdata',
                host: '192.168.10.1',
                snmp_port: 161,
                snmp_community: 'public',
                telnet_port: 23,
                telnet_user: 'admin',
                telnet_pass: 'admin',
                pon_ports_count: 4,
                description: '',
              })
              setActiveTab('add')
            }}
            className={`flex-1 py-1.5 rounded-lg transition ${
              activeTab === 'add'
                ? 'bg-white dark:bg-slate-900 text-violet-600 dark:text-violet-400 shadow-sm'
                : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
            }`}
          >
            {editingOltId ? 'Edit OLT' : '+ Tambah OLT via SNMP'}
          </button>
        </div>

        {activeTab === 'list' ? (
          <div className="space-y-3">
            {olts.length === 0 ? (
              <div className="p-8 text-center text-slate-400 border border-dashed border-slate-200 dark:border-slate-800 rounded-xl">
                <Server size={32} className="mx-auto mb-2 opacity-50 text-slate-400" />
                <p className="text-sm font-semibold">Belum ada OLT yang terdaftar</p>
                <p className="text-xs text-slate-500 mt-1">
                  Klik tab "+ Tambah OLT via SNMP" untuk menambahkan OLT C-Data, VSOL, atau HSGQ.
                </p>
              </div>
            ) : (
              olts.map((olt) => (
                <div
                  key={olt.id}
                  className="p-4 bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700/80 rounded-xl space-y-3"
                >
                  <div className="flex items-start justify-between">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-bold text-slate-800 dark:text-white text-sm">
                          {olt.name}
                        </span>
                        <span className="px-2 py-0.5 rounded text-[10px] font-bold uppercase bg-violet-100 text-violet-800 dark:bg-violet-950/60 dark:text-violet-300">
                          {olt.brand}
                        </span>
                        <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800 flex items-center gap-1">
                          <Router size={10} />
                          {olt.router_name || (routers.find((r) => r.id === olt.router_id)?.name) || 'Router Utama'}
                        </span>
                      </div>
                      <p className="text-xs font-mono text-slate-500 dark:text-slate-400 mt-0.5">
                        {olt.host}:{olt.snmp_port} • Community: <strong>{olt.snmp_community}</strong> • {olt.pon_ports_count} Port PON
                      </p>
                      {olt.description && (
                        <p className="text-[11px] text-slate-400 mt-1">{olt.description}</p>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        onClick={() => handleTest(olt.id)}
                        disabled={testingId === olt.id}
                        className="px-2.5 py-1 text-xs rounded-lg font-semibold bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:border-violet-500 text-slate-700 dark:text-slate-300 flex items-center gap-1.5 shadow-sm transition"
                      >
                        {testingId === olt.id ? (
                          <Loader2 size={12} className="animate-spin text-violet-600" />
                        ) : (
                          <Signal size={12} className="text-emerald-500" />
                        )}
                        Cek Koneksi
                      </button>
                      <button
                        onClick={() => handleScan(olt.id)}
                        disabled={scanningId === olt.id}
                        className="px-2.5 py-1 text-xs rounded-lg font-semibold bg-violet-600 hover:bg-violet-700 text-white flex items-center gap-1.5 shadow-sm transition"
                      >
                        {scanningId === olt.id ? (
                          <Loader2 size={12} className="animate-spin" />
                        ) : (
                          <Radio size={12} />
                        )}
                        Scan ONUs
                      </button>
                      <button
                        onClick={() => handleEdit(olt)}
                        className="p-1 text-slate-400 hover:text-violet-500 transition"
                        title="Edit OLT"
                      >
                        <Edit3 size={15} />
                      </button>
                      <button
                        onClick={() => handleDelete(olt.id, olt.name)}
                        className="p-1 text-slate-400 hover:text-rose-500 transition"
                        title="Hapus OLT"
                      >
                        <Trash2 size={15} />
                      </button>
                    </div>
                  </div>

                  {/* Test Result Banner */}
                  {testResult && testResult.id === olt.id && (
                    <div
                      className={`p-2.5 rounded-lg text-xs flex items-center gap-2 ${
                        testResult.reachable
                          ? 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-900'
                          : 'bg-rose-50 text-rose-800 dark:bg-rose-950/40 dark:text-rose-300 border border-rose-200 dark:border-rose-900'
                      }`}
                    >
                      {testResult.reachable ? <CheckCircle2 size={15} /> : <AlertCircle size={15} />}
                      <span>
                        Status: <strong>{testResult.reachable ? 'Tersambung Online' : 'Tidak Terjangkau'}</strong>
                        {testResult.latency_ms && ` (${testResult.latency_ms} ms)`} — {testResult.details}
                      </span>
                    </div>
                  )}

                  {/* Scan Result */}
                  {scanResult && scanResult.id === olt.id && (
                    <div className="p-3 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg space-y-2.5">
                      <div className="flex items-center justify-between text-xs font-bold text-slate-700 dark:text-slate-300">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span>Daftar ONU ({scanResult.items.length} unit):</span>
                          {scanResult.source === 'SNMP Live' ? (
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300 border border-emerald-200">
                              🟢 Live SNMP (Real OLT)
                            </span>
                          ) : (
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300 border border-amber-200" title="IP OLT lokal belum tembus dari server cloud">
                              🟡 Mode Simulasi (OLT belum tembus IP/VPN)
                            </span>
                          )}
                        </div>
                        <button
                          onClick={() => setScanResult(null)}
                          className="text-slate-400 hover:text-slate-600"
                        >
                          Tutup
                        </button>
                      </div>

                      {/* Port breakdown badges */}
                      {scanResult.breakdown && Object.keys(scanResult.breakdown).length > 0 && (
                        <div className="flex items-center gap-1.5 flex-wrap">
                          {Object.entries(scanResult.breakdown).map(([p, cnt]) => (
                            <span
                              key={p}
                              className="px-2 py-0.5 rounded text-[10px] font-semibold bg-violet-50 text-violet-700 dark:bg-violet-950/40 dark:text-violet-300 border border-violet-200 dark:border-violet-900"
                            >
                              {p}: <strong>{cnt} ONU</strong>
                            </span>
                          ))}
                        </div>
                      )}

                      <div className="max-h-40 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 text-[11px]">
                        {scanResult.items.map((it, idx) => (
                          <div key={idx} className="py-1.5 flex items-center justify-between">
                            <span className="font-mono text-slate-800 dark:text-slate-200">
                              {it.pon_port} #{it.onu_id} • <strong>{it.onu_sn}</strong> ({it.onu_model})
                              {it.description ? (
                                <span className="ml-1.5 text-violet-600 dark:text-violet-400 font-sans font-semibold">
                                  — {it.description}
                                </span>
                              ) : null}
                            </span>
                            <span
                              className={`px-1.5 py-0.5 rounded font-bold ${
                                it.status === 'normal'
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : it.status === 'los' || (it.rx_power != null && Number(it.rx_power) <= -35)
                                  ? 'text-rose-600 dark:text-rose-400'
                                  : 'text-amber-600 dark:text-amber-400'
                              }`}
                            >
                              {it.status === 'los' || (it.rx_power != null && Number(it.rx_power) <= -35)
                                ? 'LOS (-inf)'
                                : it.rx_power != null && it.rx_power !== ''
                                ? `${Number(it.rx_power).toFixed(2)} dBm`
                                : '-'}
                            </span>
                          </div>
                        ))}
                      </div>

                      <button
                        onClick={async () => {
                          setImportingId(olt.id)
                          try {
                            const res = await autoScanCustomers(olt.id, { items: scanResult.items })
                            alert(res.message || 'Berhasil mensinkronkan semua ONU ke daftar pelanggan!')
                            onReload()
                            onClose()
                          } catch (e) {
                            alert('Gagal impor ONU: ' + (e?.response?.data?.detail || e.message))
                          } finally {
                            setImportingId(null)
                          }
                        }}
                        disabled={importingId === olt.id}
                        className="w-full mt-2 py-2 bg-gradient-to-r from-violet-600 to-indigo-600 hover:from-violet-700 hover:to-indigo-700 disabled:opacity-50 text-white rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition shadow-sm"
                      >
                        {importingId === olt.id ? (
                          <>
                            <Loader2 size={14} className="animate-spin text-white" />
                            <span>Mengimpor ONU ke FTTH...</span>
                          </>
                        ) : (
                          <>
                            <Zap size={14} className="text-amber-300" />
                            <span>Tampilkan List ONU Ini ke Menu FTTH</span>
                          </>
                        )}
                      </button>
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-3.5 text-xs">
            {/* Router Selector */}
            <div className="p-3 bg-indigo-50/60 dark:bg-indigo-950/30 rounded-xl border border-indigo-200/80 dark:border-indigo-900/60">
              <label className="block font-bold text-indigo-900 dark:text-indigo-200 mb-1 flex items-center gap-1.5">
                <Router size={14} className="text-indigo-600 dark:text-indigo-400" />
                Router MikroTik Induk *
              </label>
              <select
                value={form.router_id || ''}
                onChange={(e) => setForm({ ...form, router_id: e.target.value ? Number(e.target.value) : null })}
                className="w-full px-3 py-2 rounded-lg border border-indigo-200 dark:border-indigo-800 bg-white dark:bg-slate-800 text-slate-800 dark:text-white font-semibold"
                required
              >
                {routers && routers.length > 0 ? (
                  routers.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name} ({r.host})
                    </option>
                  ))
                ) : (
                  <option value="">Router Default</option>
                )}
              </select>
              <p className="text-[11px] text-indigo-700/80 dark:text-indigo-300/70 mt-1">
                OLT ini akan terikat secara eksklusif ke Router MikroTik ini (OLT & PPPoE tidak tercampur antar router).
              </p>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Nama OLT *
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g. OLT C-Data Sentral"
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-white"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Merk / Tipe OLT *
                </label>
                <select
                  value={form.brand}
                  onChange={(e) => setForm({ ...form, brand: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-white"
                >
                  <option value="cdata">C-Data (EPON / GPON)</option>
                  <option value="vsol">VSOL (V1600 Series)</option>
                  <option value="hioso">HIOSO (HA7302 / HA7304 / HA7308 / GPON)</option>
                  <option value="hsgq">HSGQ (EPON / GPON)</option>
                  <option value="generic">Generic IEEE EPON / GPON</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-3">
              <div className="col-span-2">
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Host / IP OLT *
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g. 192.168.10.1 atau IP Publik/VPN"
                  value={form.host}
                  onChange={(e) => setForm({ ...form, host: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-white font-mono"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Port PON
                </label>
                <select
                  value={form.pon_ports_count}
                  onChange={(e) => setForm({ ...form, pon_ports_count: Number(e.target.value) })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-white"
                >
                  <option value={4}>4 Port PON</option>
                  <option value={8}>8 Port PON</option>
                  <option value={16}>16 Port PON</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Port SNMP (UDP)
                </label>
                <input
                  type="number"
                  value={form.snmp_port}
                  onChange={(e) => setForm({ ...form, snmp_port: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-white font-mono"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  SNMP Community (v2c)
                </label>
                <input
                  type="text"
                  value={form.snmp_community}
                  onChange={(e) => setForm({ ...form, snmp_community: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-white font-mono"
                />
              </div>
            </div>

            <div>
              <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Deskripsi / Lokasi OLT
              </label>
              <input
                type="text"
                placeholder="e.g. OLT Rak Sentral Lantai 2"
                value={form.description}
                onChange={(e) => setForm({ ...form, description: e.target.value })}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-white"
              />
            </div>

            <div className="pt-2 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setEditingOltId(null)
                  setActiveTab('list')
                }}
                className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="px-5 py-2 rounded-lg bg-violet-600 hover:bg-violet-700 text-white font-semibold flex items-center gap-1.5 shadow"
              >
                {submitting && <Loader2 size={13} className="animate-spin" />}
                {editingOltId ? 'Simpan Perubahan' : 'Simpan OLT'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>,
    document.body
  )
}

// ── Modals: 4 & 5. Sync ONU to MikroTik PPPoE Modal ─────────
function SyncOnuToPppoeModal({ isOpen, onClose, customer, secrets, activeSessions, onSyncSuccess }) {
  const [searchTerm, setSearchTerm] = useState('')
  const [selectedSecret, setSelectedSecret] = useState(null)
  const [customerName, setCustomerName] = useState('')
  const [packageName, setPackageName] = useState('20 Mbps')
  const [saving, setSaving] = useState(false)
  const [availableSecrets, setAvailableSecrets] = useState(secrets || [])
  const [loadingSecrets, setLoadingSecrets] = useState(false)

  // Fetch secrets if empty when modal opens
  useEffect(() => {
    if (secrets && secrets.length > 0) {
      setAvailableSecrets(secrets)
    } else if (isOpen) {
      setLoadingSecrets(true)
      getPppSecrets()
        .then((res) => setAvailableSecrets(res || []))
        .catch(() => setAvailableSecrets([]))
        .finally(() => setLoadingSecrets(false))
    }
  }, [secrets, isOpen])

  // Extract clean customer name from ONU description
  const cleanDescAndBase = useMemo(() => {
    if (!customer?.name) return { cleanDesc: '', baseName: '' }
    let s = customer.name.trim()
    s = s.replace(/^(?:gpon|epon|pon|ont|onu)[-_ /]?(?:\d+[/:_])?(?:\d+[/:_])?\d*\s*(?:onu\s*\d+)?[:.\s#_-]*/i, '')
    s = s.replace(/^(?:onu\s*)?#?\d+[:.\s#_-]*/i, '')
    s = s.replace(/^[A-Za-z]\d+[-_]/, '')
    s = s.trim().replace(/^[-_#\s]+|[-_#\s]+$/g, '')
    if (!s || /^\d+$/.test(s)) return { cleanDesc: '', baseName: '' }
    const base = s.replace(/\s*[-_]\s*[A-Za-z0-9]{2,4}$/, '').trim()
    return { cleanDesc: s, baseName: base || s }
  }, [customer?.name])

  // Pre-fill when modal opens & smart match
  useEffect(() => {
    if (customer && isOpen) {
      const { cleanDesc, baseName } = cleanDescAndBase
      const defaultName = cleanDesc || (customer.name?.startsWith('ONU PON') ? '' : customer.name || '')
      setCustomerName(defaultName)
      setPackageName(customer.package_name || '20 Mbps')
      setSelectedSecret(null)
      setSearchTerm('')

      if (availableSecrets && availableSecrets.length > 0) {
        const cleanSn = (customer.onu_sn || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase()
        const normBase = (baseName || '').toLowerCase().replace(/[^a-z0-9]/g, '')
        const normDesc = (cleanDesc || '').toLowerCase().replace(/[^a-z0-9]/g, '')

        // Priority 1: Match already linked username
        let matched = null
        if (customer.pppoe_username) {
          matched = availableSecrets.find((s) => s.name === customer.pppoe_username)
        }

        // Priority 2: Match MAC / Serial Number
        if (!matched && cleanSn) {
          matched = availableSecrets.find((s) => {
            const cid = (s.caller_id || s['caller-id'] || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase()
            const cmt = (s.comment || '').toUpperCase()
            const uname = (s.name || '').toUpperCase()
            return (
              (cid && (cid === cleanSn || cleanSn.includes(cid) || cid.includes(cleanSn))) ||
              (cmt && cmt.includes(cleanSn)) ||
              (uname && uname === cleanSn)
            )
          })
        }

        // Priority 3: Match customer name extracted from OLT description
        if (!matched && normBase) {
          matched = availableSecrets.find((s) => {
            const uNorm = (s.name || '').toLowerCase().replace(/[^a-z0-9]/g, '')
            const cNorm = (s.comment || '').toLowerCase().replace(/[^a-z0-9]/g, '')
            return (
              (normBase && (normBase === uNorm || normBase === cNorm)) ||
              (normDesc && (normDesc === cNorm || normDesc === uNorm)) ||
              (normBase.length >= 4 && (uNorm.includes(normBase) || cNorm.includes(normBase)))
            )
          })
        }

        if (matched) {
          setSelectedSecret(matched)
          if (matched.comment) {
            setCustomerName(matched.comment)
          } else if (cleanDesc) {
            setCustomerName(cleanDesc)
          }
          if (matched.profile) {
            setPackageName(matched.profile)
          }
        }
      }
    }
  }, [customer, isOpen, availableSecrets, cleanDescAndBase])

  useEffect(() => {
    if (!isOpen) return
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', handleKeyDown)
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.removeEventListener('keydown', handleKeyDown)
      document.body.style.overflow = prev
    }
  }, [isOpen, onClose])

  if (!isOpen || !customer) return null

  // Active sessions map for live indicator
  const activeMap = {}
  if (Array.isArray(activeSessions)) {
    activeSessions.forEach((a) => {
      if (a.name) activeMap[a.name] = a
    })
  }

  // Filter secrets based on search term
  const filteredSecrets = (availableSecrets || []).filter((s) => {
    if (!searchTerm.trim()) return true
    const term = searchTerm.toLowerCase()
    return (
      s.name?.toLowerCase().includes(term) ||
      s.comment?.toLowerCase().includes(term) ||
      (s.caller_id || s['caller-id'])?.toLowerCase().includes(term)
    )
  })

  const handleSelectSecret = (sec) => {
    setSelectedSecret(sec)
    setCustomerName(sec.comment || sec.name)
    if (sec.profile) {
      setPackageName(sec.profile)
    }
  }

  const handleSaveSync = async () => {
    if (!selectedSecret && !customer.pppoe_username) {
      alert('Pilih salah satu akun PPPoE MikroTik untuk ditautkan.')
      return
    }
    setSaving(true)
    try {
      const usernameToBind = selectedSecret ? selectedSecret.name : customer.pppoe_username
      const finalName = customerName.trim() || usernameToBind

      await updateCustomer(customer.id, {
        pppoe_username: usernameToBind,
        name: finalName,
        package_name: packageName,
      })
      alert(`Berhasil mensinkronkan ${customer.pon_port} #${customer.onu_id} ke akun PPPoE "${usernameToBind}"!`)
      onSyncSuccess?.()
      onClose()
    } catch (e) {
      alert('Gagal sinkronisasi: ' + e.message)
    } finally {
      setSaving(false)
    }
  }

  const handleUnlink = async () => {
    if (!window.confirm(`Putuskan sinkronisasi PPPoE dari ONU ${customer.pon_port} #${customer.onu_id}?`)) return
    setSaving(true)
    try {
      await updateCustomer(customer.id, {
        pppoe_username: '',
        name: `ONU ${customer.pon_port} #${customer.onu_id}`,
      })
      alert('Sinkronisasi PPPoE telah diputuskan.')
      onSyncSuccess?.()
      onClose()
    } catch (e) {
      alert('Gagal memutuskan link: ' + e.message)
    } finally {
      setSaving(false)
    }
  }

  const cleanSn = (customer.onu_sn || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase()

  return createPortal(
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center p-4 animate-in fade-in duration-200"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        className="fixed inset-0 bg-slate-900/60 dark:bg-black/75 backdrop-blur-md transition-opacity"
        onClick={onClose}
        aria-hidden="true"
      />
      <div className="relative bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 rounded-2xl shadow-2xl w-full max-w-xl p-6 z-10 max-h-[92vh] overflow-y-auto animate-in zoom-in-95 duration-200 space-y-4">
        {/* Header */}
        <div className="flex items-center justify-between pb-3.5 border-b border-slate-100 dark:border-slate-800">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-violet-100 dark:bg-violet-950/60 text-violet-600 dark:text-violet-400 flex items-center justify-center font-bold">
              <LinkIcon size={18} />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-800 dark:text-white">
                Sync ONU ke Akun MikroTik PPPoE
              </h2>
              <p className="text-xs text-slate-400 dark:text-slate-500">
                Langkah 4 & 5: Hubungkan ONU fisik dari OLT ke akun PPPoE di MikroTik
              </p>
            </div>
          </div>
          <button onClick={onClose} className="p-1 text-slate-400 hover:text-slate-600">
            <X size={20} />
          </button>
        </div>

        {/* ONU Physical Card */}
        <div className="p-3.5 bg-violet-50/70 dark:bg-violet-950/30 border border-violet-200/80 dark:border-violet-900/40 rounded-xl space-y-2">
          <div className="text-[11px] font-bold uppercase tracking-wider text-violet-700 dark:text-violet-300">
            Data Perangkat ONU (Dari OLT Fisik)
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
            <div>
              <span className="text-slate-400 text-[10px] block">Port PON:</span>
              <strong className="font-mono text-violet-700 dark:text-violet-300">
                {customer.pon_port} #{customer.onu_id}
              </strong>
            </div>
            <div>
              <span className="text-slate-400 text-[10px] block">Serial / MAC:</span>
              <strong className="font-mono text-slate-800 dark:text-slate-200">
                {customer.onu_sn || '-'}
              </strong>
            </div>
            <div>
              <span className="text-slate-400 text-[10px] block">Model:</span>
              <span className="text-slate-700 dark:text-slate-300">{customer.onu_model || 'ONT-GE'}</span>
            </div>
            <div>
              <span className="text-slate-400 text-[10px] block">Redaman Optik:</span>
              <span
                className={`font-bold ${
                  customer.last_rx_power ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-400'
                }`}
              >
                {customer.last_rx_power ? `${customer.last_rx_power} dBm` : '-'}
              </span>
            </div>
          </div>

          {customer.pppoe_username && (
            <div className="pt-2 border-t border-violet-200/50 dark:border-violet-900/30 flex items-center justify-between text-xs">
              <span className="text-slate-500">
                Saat ini tertaut ke: <strong className="font-mono text-violet-700 dark:text-violet-300">{customer.pppoe_username}</strong>
              </span>
              <button
                type="button"
                onClick={handleUnlink}
                disabled={saving}
                className="px-2 py-0.5 rounded text-[11px] font-semibold text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition flex items-center gap-1"
              >
                <Unlink size={12} />
                Putus Link
              </button>
            </div>
          )}
        </div>

        {/* Secret Selector */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <label className="text-xs font-bold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
              <span>Pilih Akun PPPoE MikroTik ({filteredSecrets.length} akun tersedia)</span>
              {loadingSecrets && <Loader2 size={12} className="animate-spin text-violet-600" />}
            </label>
          </div>

          <div className="relative">
            <Search className="absolute left-3 top-2.5 text-slate-400" size={14} />
            <input
              type="text"
              placeholder="Cari username PPPoE, nama pelanggan, atau MAC address..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full pl-9 pr-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-white"
            />
          </div>

          {/* List of Secrets */}
          <div className="max-h-48 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl bg-white dark:bg-slate-900 text-xs">
            {filteredSecrets.length === 0 ? (
              <div className="p-4 text-center text-slate-400 text-xs">
                {loadingSecrets ? 'Memuat akun PPPoE dari MikroTik...' : 'Tidak ada akun PPPoE yang cocok dengan pencarian.'}
              </div>
            ) : (
              filteredSecrets.map((s) => {
                const isSelected = selectedSecret?.name === s.name || (!selectedSecret && customer.pppoe_username === s.name)
                const isLiveOnline = !!activeMap[s.name]
                const secretMacClean = (s.caller_id || s['caller-id'] || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase()
                const isMacMatch = secretMacClean && cleanSn && (secretMacClean === cleanSn || cleanSn.includes(secretMacClean) || secretMacClean.includes(cleanSn))
                
                const { cleanDesc, baseName } = cleanDescAndBase
                const normBase = (baseName || '').toLowerCase().replace(/[^a-z0-9]/g, '')
                const uNorm = (s.name || '').toLowerCase().replace(/[^a-z0-9]/g, '')
                const cNorm = (s.comment || '').toLowerCase().replace(/[^a-z0-9]/g, '')
                const isNameMatch = normBase && (normBase === uNorm || normBase === cNorm || (normBase.length >= 4 && (uNorm.includes(normBase) || cNorm.includes(normBase))))

                return (
                  <div
                    key={s.name}
                    onClick={() => handleSelectSecret(s)}
                    className={`p-2.5 flex items-center justify-between cursor-pointer transition ${
                      isSelected
                        ? 'bg-violet-50/80 dark:bg-violet-950/40 text-violet-900 dark:text-violet-200'
                        : 'hover:bg-slate-50 dark:hover:bg-slate-800/60'
                    }`}
                  >
                    <div>
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono font-bold text-slate-800 dark:text-slate-200">
                          {s.name}
                        </span>
                        {isLiveOnline && (
                          <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" title="Sedang Online di MikroTik" />
                        )}
                        {isMacMatch && (
                          <span className="px-1.5 py-0.2 rounded text-[10px] font-bold bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300 border border-amber-300">
                            ⭐ Rekomendasi (MAC Cocok)
                          </span>
                        )}
                        {isNameMatch && !isMacMatch && (
                          <span className="px-1.5 py-0.2 rounded text-[10px] font-bold bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300 border border-emerald-300">
                            ⭐ Rekomendasi (Nama Cocok)
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-2 text-[11px] text-slate-400 mt-0.5">
                        <span>{s.comment ? `Nama: ${s.comment}` : 'Tanpa Komentar'}</span>
                        <span>•</span>
                        <span>Paket: {s.profile || 'default'}</span>
                        {s.caller_id && (
                          <>
                            <span>•</span>
                            <span className="font-mono">MAC: {s.caller_id}</span>
                          </>
                        )}
                      </div>
                    </div>

                    <button
                      type="button"
                      className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition ${
                        isSelected
                          ? 'bg-violet-600 text-white'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-violet-100 hover:text-violet-700'
                      }`}
                    >
                      {isSelected ? 'Terpilih' : 'Pilih'}
                    </button>
                  </div>
                )
              })
            )}
          </div>
        </div>

        {/* Editable customer name & package details */}
        <div className="grid grid-cols-2 gap-3 text-xs pt-1">
          <div>
            <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
              Nama Pelanggan (Asli)
            </label>
            <input
              type="text"
              placeholder="e.g. Budi Santoso"
              value={customerName}
              onChange={(e) => setCustomerName(e.target.value)}
              className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-white"
            />
          </div>
          <div>
            <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
              Profil Paket
            </label>
            <input
              type="text"
              placeholder="e.g. 20 Mbps"
              value={packageName}
              onChange={(e) => setPackageName(e.target.value)}
              className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-white"
            />
          </div>
        </div>

        {/* Modal Actions */}
        <div className="pt-2 flex items-center justify-end gap-2 border-t border-slate-100 dark:border-slate-800">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs"
          >
            Batal
          </button>
          <button
            type="button"
            onClick={handleSaveSync}
            disabled={saving || (!selectedSecret && !customer.pppoe_username)}
            className="px-5 py-2 rounded-lg bg-gradient-to-r from-violet-600 to-indigo-600 hover:from-violet-700 hover:to-indigo-700 text-white font-semibold flex items-center gap-1.5 text-xs shadow-md transition disabled:opacity-50"
          >
            {saving ? <Loader2 size={13} className="animate-spin" /> : <LinkIcon size={13} />}
            Simpan Sinkronisasi ke MikroTik
          </button>
        </div>
      </div>
    </div>,
    document.body
  )
}

// ── Modals: Preview & Confirmation for PPPoE Auto-Sync ───────
function SyncPreviewModal({ isOpen, onClose, previewData, onApplySuccess, onRefresh, refreshing }) {
  if (!isOpen || !previewData) return null

  const [items, setItems] = useState(previewData.items || [])
  const [selectedSns, setSelectedSns] = useState(() => {
    const init = new Set()
    ;(previewData.items || []).forEach((it) => {
      if (it.selected && it.matched_uname) init.add(it.onu_sn)
    })
    return init
  })
  const [filterTab, setFilterTab] = useState('all') // all, high, medium, none
  const [searchTerm, setSearchTerm] = useState('')
  const [applying, setApplying] = useState(false)
  const [editingSn, setEditingSn] = useState(null)
  const [editUname, setEditUname] = useState('')

  useEffect(() => {
    if (previewData?.items) {
      setItems(previewData.items)
      const init = new Set()
      previewData.items.forEach((it) => {
        if (it.selected && it.matched_uname) init.add(it.onu_sn)
      })
      setSelectedSns(init)
    }
  }, [previewData])

  const filteredItems = useMemo(() => {
    return items.filter((it) => {
      if (filterTab === 'high' && it.confidence !== 'high') return false
      if (filterTab === 'medium' && it.confidence !== 'medium') return false
      if (filterTab === 'none' && it.confidence !== 'none') return false

      if (searchTerm) {
        const q = searchTerm.toLowerCase()
        const matchSn = (it.onu_sn || '').toLowerCase().includes(q)
        const matchName = (it.onu_name || '').toLowerCase().includes(q)
        const matchDesc = (it.clean_desc || '').toLowerCase().includes(q)
        const matchUname = (it.matched_uname || '').toLowerCase().includes(q)
        const matchCust = (it.matched_cust_name || '').toLowerCase().includes(q)
        if (!matchSn && !matchName && !matchDesc && !matchUname && !matchCust) return false
      }
      return true
    })
  }, [items, filterTab, searchTerm])

  const toggleSelect = (sn) => {
    setSelectedSns((prev) => {
      const next = new Set(prev)
      if (next.has(sn)) next.delete(sn)
      else next.add(sn)
      return next
    })
  }

  const selectAllHigh = () => {
    const next = new Set(selectedSns)
    items.forEach((it) => {
      if (it.confidence === 'high' && it.matched_uname) next.add(it.onu_sn)
    })
    setSelectedSns(next)
  }

  const selectAllVisible = () => {
    const next = new Set(selectedSns)
    filteredItems.forEach((it) => {
      if (it.matched_uname) next.add(it.onu_sn)
    })
    setSelectedSns(next)
  }

  const deselectAll = () => {
    setSelectedSns(new Set())
  }

  const startEditUname = (it) => {
    setEditingSn(it.onu_sn)
    setEditUname(it.matched_uname || '')
  }

  const saveEditUname = (sn) => {
    setItems((prev) =>
      prev.map((it) => {
        if (it.onu_sn === sn) {
          const newU = editUname.trim()
          return {
            ...it,
            matched_uname: newU,
            confidence: newU ? 'high' : 'none',
            confidence_label: newU ? '🟢 Diisi Manual oleh Operator' : '⚪ Belum Ada Akun',
          }
        }
        return it
      })
    )
    if (editUname.trim()) {
      setSelectedSns((prev) => new Set(prev).add(sn))
    }
    setEditingSn(null)
  }

  const handleApply = async () => {
    const bindings = items
      .filter((it) => selectedSns.has(it.onu_sn) && it.matched_uname)
      .map((it) => ({
        customer_id: it.customer_id,
        onu_sn: it.onu_sn,
        pppoe_username: it.matched_uname,
        name: it.matched_cust_name,
        package_name: it.matched_profile,
        router_id: previewData.router_id,
      }))

    if (bindings.length === 0) {
      alert('Pilih minimal 1 ONU yang memiliki akun PPPoE untuk diterapkan.')
      return
    }

    setApplying(true)
    try {
      const res = await applySyncBindings(bindings)
      alert(res.message || `Berhasil menautkan ${res.applied} akun PPPoE!`)
      if (onApplySuccess) onApplySuccess()
      onClose()
    } catch (e) {
      alert('Gagal menerapkan sinkronisasi: ' + (e?.response?.data?.detail || e.message))
    } finally {
      setApplying(false)
    }
  }

  const totalSelected = items.filter((it) => selectedSns.has(it.onu_sn) && it.matched_uname).length

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-slate-950/80 backdrop-blur-sm animate-fade-in">
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-5xl max-h-[92vh] flex flex-col shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="p-4 sm:p-5 border-b border-slate-100 dark:border-slate-800 flex items-start justify-between bg-slate-50/50 dark:bg-slate-800/30">
          <div>
            <div className="flex items-center gap-2">
              <span className="p-2 rounded-xl bg-violet-500/10 text-violet-600 dark:text-violet-400">
                <Eye size={20} />
              </span>
              <h3 className="text-base sm:text-lg font-bold text-slate-900 dark:text-white">
                Preview & Konfirmasi Auto-Sync PPPoE
              </h3>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Verifikasi usulan kecocokan akun PPPoE MikroTik ke ONU OLT sebelum disimpan ke database.
            </p>
          </div>
          <div className="flex items-center gap-2">
            {onRefresh && (
              <button
                type="button"
                onClick={onRefresh}
                disabled={refreshing}
                className="px-3 py-1.5 rounded-xl border border-indigo-200 dark:border-indigo-800 bg-indigo-50/70 hover:bg-indigo-100 dark:bg-indigo-950/50 dark:hover:bg-indigo-900/60 text-xs font-semibold text-indigo-700 dark:text-indigo-300 flex items-center gap-1.5 transition disabled:opacity-60 shadow-sm"
                title="Muat ulang data akun PPPoE terbaru dari MikroTik jika Anda baru saja mengubah komentar/secret di Winbox"
              >
                <RefreshCw size={13} className={refreshing ? 'animate-spin text-indigo-600' : 'text-indigo-600'} />
                <span>{refreshing ? 'Memuat...' : 'Muat Ulang MikroTik'}</span>
              </button>
            )}
            <button
              onClick={onClose}
              className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        {/* Stats Pill Bar */}
        <div className="px-5 py-3 border-b border-slate-100 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-medium">
              Total ONU: <b>{previewData.total_onus || 0}</b>
            </span>
            <span className="px-2.5 py-1 rounded-lg bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 font-medium border border-emerald-500/20">
              🟢 High Confidence: <b>{previewData.high_count || 0}</b>
            </span>
            <span className="px-2.5 py-1 rounded-lg bg-amber-500/10 text-amber-600 dark:text-amber-400 font-medium border border-amber-500/20">
              🟡 Perlu Verifikasi: <b>{previewData.medium_count || 0}</b>
            </span>
            <span className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 font-medium">
              ⚪ Belum Cocok: <b>{previewData.unmatched_count || 0}</b>
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={selectAllHigh}
              className="text-xs text-emerald-600 dark:text-emerald-400 hover:underline font-semibold"
            >
              Pilih High Saja
            </button>
            <span className="text-slate-300 dark:text-slate-700">|</span>
            <button
              type="button"
              onClick={selectAllVisible}
              className="text-xs text-violet-600 dark:text-violet-400 hover:underline font-semibold"
            >
              Pilih Semua
            </button>
            <span className="text-slate-300 dark:text-slate-700">|</span>
            <button
              type="button"
              onClick={deselectAll}
              className="text-xs text-rose-500 hover:underline font-semibold"
            >
              Batal Semua
            </button>
          </div>
        </div>

        {/* Filter Tabs & Search */}
        <div className="px-5 py-2.5 border-b border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/20 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-1 w-full sm:w-auto overflow-x-auto pb-1 sm:pb-0">
            <button
              onClick={() => setFilterTab('all')}
              className={`px-3 py-1.5 rounded-lg font-medium transition ${
                filterTab === 'all'
                  ? 'bg-violet-600 text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              Semua ({items.length})
            </button>
            <button
              onClick={() => setFilterTab('high')}
              className={`px-3 py-1.5 rounded-lg font-medium transition ${
                filterTab === 'high'
                  ? 'bg-emerald-600 text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              🟢 High ({previewData.high_count || 0})
            </button>
            <button
              onClick={() => setFilterTab('medium')}
              className={`px-3 py-1.5 rounded-lg font-medium transition ${
                filterTab === 'medium'
                  ? 'bg-amber-600 text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              🟡 Review ({previewData.medium_count || 0})
            </button>
            <button
              onClick={() => setFilterTab('none')}
              className={`px-3 py-1.5 rounded-lg font-medium transition ${
                filterTab === 'none'
                  ? 'bg-slate-600 text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              ⚪ Belum Cocok ({previewData.unmatched_count || 0})
            </button>
          </div>

          <div className="relative w-full sm:w-64">
            <Search size={14} className="absolute left-2.5 top-2.5 text-slate-400" />
            <input
              type="text"
              placeholder="Cari SN, nama, username..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full pl-8 pr-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-white focus:outline-none focus:ring-1 focus:ring-violet-500"
            />
          </div>
        </div>

        {/* Preview Table */}
        <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 min-h-[300px]">
          {filteredItems.length === 0 ? (
            <div className="p-8 text-center text-slate-400 text-xs">
              Tidak ada data ONU yang sesuai dengan filter atau pencarian ini.
            </div>
          ) : (
            <table className="w-full text-left border-collapse text-xs">
              <thead className="sticky top-0 bg-slate-50 dark:bg-slate-800/90 backdrop-blur-sm z-10 text-slate-500 dark:text-slate-400 font-semibold border-b border-slate-100 dark:border-slate-800">
                <tr>
                  <th className="p-3 w-10 text-center">Pilih</th>
                  <th className="p-3">Port / ONU SN</th>
                  <th className="p-3">Nama ONU di OLT</th>
                  <th className="p-3">Usulan Akun PPPoE MikroTik</th>
                  <th className="p-3">Tingkat Keyakinan</th>
                  <th className="p-3">Paket</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {filteredItems.map((it) => {
                  const isChecked = selectedSns.has(it.onu_sn)
                  const isEditing = editingSn === it.onu_sn
                  return (
                    <tr
                      key={it.onu_sn}
                      className={`hover:bg-slate-50/70 dark:hover:bg-slate-800/40 transition ${
                        isChecked ? 'bg-violet-50/20 dark:bg-violet-950/10' : ''
                      }`}
                    >
                      <td className="p-3 text-center">
                        <input
                          type="checkbox"
                          checked={isChecked}
                          disabled={!it.matched_uname && !isEditing}
                          onChange={() => toggleSelect(it.onu_sn)}
                          className="rounded border-slate-300 text-violet-600 focus:ring-violet-500 cursor-pointer disabled:opacity-30"
                        />
                      </td>

                      <td className="p-3">
                        <div className="font-semibold text-slate-800 dark:text-slate-200">
                          {it.pon_port} #{it.onu_id}
                        </div>
                        <div className="font-mono text-[11px] text-slate-500 flex items-center gap-1 mt-0.5">
                          <span>{it.onu_sn}</span>
                          <button
                            onClick={() => navigator.clipboard.writeText(it.onu_sn)}
                            title="Copy SN"
                            className="hover:text-slate-800 dark:hover:text-slate-200"
                          >
                            <Copy size={11} />
                          </button>
                        </div>
                      </td>

                      <td className="p-3">
                        <div className="font-medium text-slate-800 dark:text-white">
                          {it.clean_desc || it.onu_name || '-'}
                        </div>
                        {it.clean_desc && it.onu_name !== it.clean_desc && (
                          <div className="text-[10px] text-slate-400 truncate max-w-xs" title={it.onu_name}>
                            Raw: {it.onu_name}
                          </div>
                        )}
                      </td>

                      <td className="p-3">
                        {isEditing ? (
                          <div className="flex items-center gap-1">
                            <input
                              type="text"
                              value={editUname}
                              onChange={(e) => setEditUname(e.target.value)}
                              placeholder="Ketik username PPPoE..."
                              className="px-2 py-1 rounded border border-violet-500 text-xs bg-white dark:bg-slate-800 text-slate-800 dark:text-white w-40"
                              autoFocus
                            />
                            <button
                              onClick={() => saveEditUname(it.onu_sn)}
                              className="p-1 rounded bg-emerald-600 text-white hover:bg-emerald-700"
                            >
                              <Check size={12} />
                            </button>
                            <button
                              onClick={() => setEditingSn(null)}
                              className="p-1 rounded bg-slate-200 dark:bg-slate-700 text-slate-600 dark:text-slate-300"
                            >
                              <X size={12} />
                            </button>
                          </div>
                        ) : (
                          <div className="flex items-center gap-1.5">
                            {it.matched_uname ? (
                              <span className="font-mono font-semibold text-violet-600 dark:text-violet-400 bg-violet-500/10 px-2 py-0.5 rounded">
                                {it.matched_uname}
                              </span>
                            ) : (
                              <span className="text-slate-400 italic">Belum ada akun cocok</span>
                            )}
                            <button
                              onClick={() => startEditUname(it)}
                              title="Edit / Ganti Akun PPPoE Manual"
                              className="text-slate-400 hover:text-violet-500 p-0.5 rounded hover:bg-slate-100 dark:hover:bg-slate-800"
                            >
                              <Edit3 size={12} />
                            </button>
                          </div>
                        )}
                        {it.current_pppoe && it.current_pppoe !== it.matched_uname && (
                          <div className="text-[10px] text-amber-500 mt-0.5">
                            Sebelumnya: {it.current_pppoe}
                          </div>
                        )}
                      </td>

                      <td className="p-3">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium ${
                            it.confidence === 'high'
                              ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20'
                              : it.confidence === 'medium'
                              ? 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/20'
                              : 'bg-slate-100 dark:bg-slate-800 text-slate-400 border border-slate-200 dark:border-slate-700'
                          }`}
                        >
                          {it.confidence_label}
                        </span>
                      </td>

                      <td className="p-3 text-slate-600 dark:text-slate-300 font-medium">
                        {it.matched_profile || '20 Mbps'}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          )}
        </div>

        {/* Modal Footer */}
        <div className="p-4 border-t border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/40 flex flex-col sm:flex-row items-center justify-between gap-3">
          <div className="text-xs text-slate-500 dark:text-slate-400">
            Terpilih:{' '}
            <b className="text-violet-600 dark:text-violet-400 text-sm">{totalSelected}</b> dari{' '}
            <b>{items.length}</b> ONU untuk ditautkan ke Router #{previewData.router_id || 'Aktif'}.
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={applying}
              className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold"
            >
              Batal
            </button>
            <button
              type="button"
              onClick={handleApply}
              disabled={applying || totalSelected === 0}
              className="px-5 py-2 rounded-lg bg-gradient-to-r from-violet-600 to-indigo-600 hover:from-violet-700 hover:to-indigo-700 text-white font-semibold flex items-center gap-1.5 text-xs shadow-md transition disabled:opacity-50"
            >
              {applying ? <Loader2 size={13} className="animate-spin" /> : <CheckCircle2 size={13} />}
              Terapkan Sinkronisasi ({totalSelected} Terpilih)
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  )
}

// ── Main Customer & FTTH Management Page ───────────────────
export default function CustomerMonitor() {
  const { t } = useLanguage()
  const { activeRouter, activeRouterId, routers } = useRouter()

  const [customers, setCustomers] = useState([])
  const [olts, setOlts] = useState([])
  const [stats, setStats] = useState({
    total: 0,
    active: 0,
    normal: 0,
    warning: 0,
    critical: 0,
    los: 0,
  })
  const [secrets, setSecrets] = useState([])
  const [activeSessions, setActiveSessions] = useState([])
  const [loading, setLoading] = useState(true)

  // Filters & Selected OLT
  const [search, setSearch] = useState('')
  const [selectedOlt, setSelectedOlt] = useState('')
  const [selectedPonPort, setSelectedPonPort] = useState('')
  const [selectedSyncStatus, setSelectedSyncStatus] = useState('') // 'synced' | 'unsynced' | ''
  const [selectedTier, setSelectedTier] = useState('')

  // Modals state
  const [oltModalOpen, setOltModalOpen] = useState(false)
  const [genieAcsModalOpen, setGenieAcsModalOpen] = useState(false)
  const [genieAcsInfo, setGenieAcsInfo] = useState({ online: false, count: 0, enabled: false })
  const [syncTargetCustomer, setSyncTargetCustomer] = useState(null)
  const [syncPreviewOpen, setSyncPreviewOpen] = useState(false)
  const [syncPreviewData, setSyncPreviewData] = useState(null)

  // Quick Action Loading states
  const [testingOlt, setTestingOlt] = useState(false)
  const [oltTestResult, setOltTestResult] = useState(null)
  const [scanningOlt, setScanningOlt] = useState(false)
  const [autoSyncingAll, setAutoSyncingAll] = useState(false)
  const [checkingAll, setCheckingAll] = useState(false)
  const [checkingSingleId, setCheckingSingleId] = useState(null)

  // Load master data
  const loadData = async () => {
    try {
      const [custRes, oltRes, statRes] = await Promise.all([
        getCustomers({
          search,
          status: selectedTier || undefined,
          olt_id: selectedOlt ? Number(selectedOlt) : undefined,
          router_id: activeRouterId || undefined,
        }),
        getOlts(activeRouterId),
        getCustomerStats(activeRouterId, selectedOlt ? Number(selectedOlt) : undefined),
      ])
      setCustomers(custRes || [])
      setOlts(oltRes || [])
      setStats(statRes || { total: 0, active: 0, normal: 0, warning: 0, critical: 0, los: 0 })

      // Auto-select primary OLT if none selected or if previously selected OLT doesn't belong to this router
      if (oltRes && oltRes.length > 0) {
        const oltMatch = oltRes.find((o) => String(o.id) === String(selectedOlt))
        if (!selectedOlt || !oltMatch) {
          setSelectedOlt(String(oltRes[0].id))
        }
      } else {
        setSelectedOlt('')
      }
    } catch (e) {
      console.error('Failed to load FTTH customer data:', e)
    } finally {
      setLoading(false)
    }
  }

  // Load PPPoE secrets & active sessions from MikroTik for binding
  useEffect(() => {
    getPppSecrets()
      .then((res) => setSecrets(res || []))
      .catch(() => setSecrets([]))

    getPppActive()
      .then((res) => setActiveSessions(res || []))
      .catch(() => setActiveSessions([]))
  }, [activeRouterId])

  useEffect(() => {
    loadData()
  }, [search, selectedOlt, selectedTier, activeRouterId])

  useEffect(() => {
    getGenieAcsSettings()
      .then((data) => {
        if (data) {
          setGenieAcsInfo({
            online: data.last_status === 'online',
            count: data.device_count || 0,
            enabled: Boolean(data.enabled),
          })
        }
      })
      .catch(() => {})
  }, [genieAcsModalOpen])

  // Step 2: Test OLT Connection via SNMP
  const handleTestOlt = async () => {
    if (!selectedOlt) {
      alert('Pilih OLT terlebih dahulu atau klik "+ Tambah OLT"')
      return
    }
    setTestingOlt(true)
    setOltTestResult(null)
    try {
      const res = await testOltConnection(Number(selectedOlt))
      setOltTestResult(res)
    } catch (e) {
      setOltTestResult({ reachable: false, details: e.message })
    } finally {
      setTestingOlt(false)
    }
  }

  // Step 2: Scan OLT ONUs by PON Ports & populate list
  const handleScanOlt = async () => {
    setScanningOlt(true)
    setOltTestResult(null)
    try {
      const res = await autoScanCustomers(selectedOlt ? Number(selectedOlt) : null, { force_scan: true }, activeRouterId)
      alert(res.message || 'Scan OLT selesai!')
      await loadData()
    } catch (e) {
      alert('Gagal scan OLT: ' + (e?.response?.data?.detail || e.message))
    } finally {
      setScanningOlt(false)
    }
  }

  // Step 4 & 5: Auto Sync all unlinked ONUs: Open Preview modal first
  const handleAutoSyncAll = async () => {
    setAutoSyncingAll(true)
    try {
      const res = await getSyncPreview(selectedOlt ? Number(selectedOlt) : null, activeRouterId)
      if (res && res.preview) {
        setSyncPreviewData(res)
        setSyncPreviewOpen(true)
      } else {
        alert(res.message || 'Tidak ada data untuk disinkronkan.')
      }
    } catch (e) {
      alert('Gagal mengambil preview sinkronisasi: ' + (e?.response?.data?.detail || e.message))
    } finally {
      setAutoSyncingAll(false)
    }
  }

  // Check single optical power
  const handleCheckOpticalSingle = async (id) => {
    setCheckingSingleId(id)
    try {
      const res = await checkCustomerOptical(id)
      setCustomers((prev) =>
        prev.map((c) =>
          c.id === id
            ? {
                ...c,
                last_rx_power: res.rx_power,
                last_tx_power: res.tx_power,
                last_olt_rx: res.olt_rx,
                last_distance: res.distance_km,
                last_optical_status: res.status,
                last_checked_at: res.timestamp,
              }
            : c
        )
      )
      getCustomerStats().then(setStats).catch(() => {})
    } catch (e) {
      alert('Gagal cek redaman: ' + e.message)
    } finally {
      setCheckingSingleId(null)
    }
  }

  // Check all optical power
  const handleCheckAllOptical = async () => {
    setCheckingAll(true)
    try {
      await checkAllOptical(selectedOlt ? Number(selectedOlt) : null)
      await loadData()
    } catch (e) {
      alert('Gagal cek redaman massal: ' + e.message)
    } finally {
      setCheckingAll(false)
    }
  }

  // Delete an ONU customer row
  const handleDeleteCustomer = async (id, name) => {
    if (!window.confirm(`Hapus ONU / Pelanggan "${name}" dari sistem?`)) return
    try {
      await deleteCustomer(id)
      loadData()
    } catch (e) {
      alert('Gagal menghapus: ' + e.message)
    }
  }

  // Calculate PON port breakdown from current customers
  const ponPortBreakdown = useMemo(() => {
    const counts = {}
    customers.forEach((c) => {
      const p = c.pon_port || 'PON 1'
      counts[p] = (counts[p] || 0) + 1
    })
    return counts
  }, [customers])

  // Filtered customer list
  const filteredCustomers = useMemo(() => {
    return customers.filter((c) => {
      if (selectedPonPort && c.pon_port !== selectedPonPort) return false
      if (selectedSyncStatus === 'synced' && !c.pppoe_username) return false
      if (selectedSyncStatus === 'unsynced' && !!c.pppoe_username) return false
      return true
    })
  }, [customers, selectedPonPort, selectedSyncStatus])

  // Current active OLT object
  const currentOlt = olts.find((o) => String(o.id) === String(selectedOlt)) || olts[0]

  return (
    <div className="space-y-5 animate-in fade-in duration-300">
      {/* ── Page Header ── */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <span className="p-2 rounded-xl bg-violet-100 text-violet-700 dark:bg-violet-950/60 dark:text-violet-300">
              <Cable size={22} />
            </span>
            <h1 className="text-xl font-bold text-slate-800 dark:text-white">
              Menu FTTH & Monitoring OLT
            </h1>
            <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-900 flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
              FTTH Live
            </span>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Sistem FTTH berpusat pada OLT fisik: Tambah OLT via SNMP → Scan ONU per Port → Tampilkan List ONU → Action Sync ke PPPoE MikroTik
          </p>
        </div>

        {/* Global Quick Action Buttons */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => setOltModalOpen(true)}
            className="px-3.5 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:border-violet-500 text-slate-700 dark:text-slate-200 rounded-xl text-xs font-semibold flex items-center gap-1.5 shadow-sm transition hover:bg-slate-50 dark:hover:bg-slate-700/60"
          >
            <Settings size={14} className="text-violet-500" />
            Kelola OLT ({olts.length})
          </button>

          <button
            onClick={() => setGenieAcsModalOpen(true)}
            className="px-3.5 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:border-emerald-500 text-slate-700 dark:text-slate-200 rounded-xl text-xs font-semibold flex items-center gap-1.5 shadow-sm transition hover:bg-slate-50 dark:hover:bg-slate-700/60"
            title="Integrasi GenieACS TR-069 (Auto-map SN ke PPPoE Username)"
          >
            <span
              className={`w-2 h-2 rounded-full ${
                genieAcsInfo.online ? 'bg-emerald-500 animate-pulse' : 'bg-slate-300 dark:bg-slate-600'
              }`}
            />
            <Radio size={14} className="text-emerald-500" />
            GenieACS {genieAcsInfo.count > 0 ? `(${genieAcsInfo.count})` : ''}
          </button>

          <button
            onClick={handleAutoSyncAll}
            disabled={autoSyncingAll}
            className="px-3.5 py-2 bg-indigo-50 hover:bg-indigo-100 dark:bg-indigo-950/50 dark:hover:bg-indigo-900/60 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-900 rounded-xl text-xs font-semibold flex items-center gap-1.5 shadow-sm transition disabled:opacity-60"
            title="Cocokkan otomatis ONU yang belum sync dengan akun PPPoE MikroTik via Nama Pelanggan, Komentar, & MAC/SN"
          >
            {autoSyncingAll ? (
              <Loader2 size={13} className="animate-spin text-indigo-600" />
            ) : (
              <LinkIcon size={13} className="text-indigo-600" />
            )}
            Auto Sync PPPoE (Nama/SN)
          </button>

          <button
            onClick={handleCheckAllOptical}
            disabled={checkingAll}
            className="px-3.5 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:border-violet-500 text-slate-700 dark:text-slate-200 rounded-xl text-xs font-semibold flex items-center gap-1.5 shadow-sm transition hover:bg-slate-50 dark:hover:bg-slate-700/60"
            title="Cek redaman optik semua ONU saat ini"
          >
            <RefreshCw size={13} className={checkingAll ? 'animate-spin text-emerald-500' : 'text-emerald-500'} />
            Cek Redaman Semua
          </button>
        </div>
      </div>

      {/* ── 5-Step Operational Flow Indicator Cards ── */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <div 
          onClick={() => setOltModalOpen(true)}
          className="cursor-pointer p-3.5 rounded-xl bg-white dark:bg-slate-800/90 border border-slate-200/90 dark:border-slate-800 hover:border-violet-500 dark:hover:border-violet-500 transition shadow-sm flex items-start gap-3 group"
        >
          <div className="w-8 h-8 rounded-lg bg-violet-100 text-violet-700 dark:bg-violet-950/70 dark:text-violet-300 flex items-center justify-center font-bold text-xs shrink-0 group-hover:scale-105 transition-transform">
            1
          </div>
          <div className="min-w-0">
            <div className="font-bold text-xs text-slate-800 dark:text-slate-100 flex items-center gap-1.5">
              <span>Tambah OLT via SNMP</span>
              <span className="text-[10px] font-mono font-semibold px-1.5 py-0.2 rounded bg-violet-50 text-violet-700 dark:bg-violet-950/60 dark:text-violet-300 border border-violet-200 dark:border-violet-900">
                {olts.length} OLT
              </span>
            </div>
            <div className="text-[11px] text-slate-400 mt-0.5 truncate">
              SNMP UDP 161 & Community v2c
            </div>
          </div>
        </div>

        <div 
          onClick={handleScanOlt}
          className="cursor-pointer p-3.5 rounded-xl bg-white dark:bg-slate-800/90 border border-slate-200/90 dark:border-slate-800 hover:border-indigo-500 dark:hover:border-indigo-500 transition shadow-sm flex items-start gap-3 group"
        >
          <div className="w-8 h-8 rounded-lg bg-indigo-100 text-indigo-700 dark:bg-indigo-950/70 dark:text-indigo-300 flex items-center justify-center font-bold text-xs shrink-0 group-hover:scale-105 transition-transform">
            2
          </div>
          <div className="min-w-0">
            <div className="font-bold text-xs text-slate-800 dark:text-slate-100 flex items-center gap-1.5">
              <span>Cek Koneksi & Scan Port</span>
              {scanningOlt && <Loader2 size={12} className="animate-spin text-indigo-500" />}
            </div>
            <div className="text-[11px] text-slate-400 mt-0.5 truncate">
              Deteksi berapa ONU per port OLT
            </div>
          </div>
        </div>

        <div 
          className="p-3.5 rounded-xl bg-white dark:bg-slate-800/90 border border-slate-200/90 dark:border-slate-800 shadow-sm flex items-start gap-3"
        >
          <div className="w-8 h-8 rounded-lg bg-emerald-100 text-emerald-700 dark:bg-emerald-950/70 dark:text-emerald-300 flex items-center justify-center font-bold text-xs shrink-0">
            3
          </div>
          <div className="min-w-0">
            <div className="font-bold text-xs text-slate-800 dark:text-slate-100 flex items-center gap-1.5">
              <span>List ONU Terdeteksi</span>
              <span className="text-[10px] font-mono font-bold px-1.5 py-0.2 rounded bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-900">
                {customers.length} ONU
              </span>
            </div>
            <div className="text-[11px] text-slate-400 mt-0.5 truncate">
              Tampil di daftar master OLT
            </div>
          </div>
        </div>

        <div 
          onClick={handleAutoSyncAll}
          className="cursor-pointer p-3.5 rounded-xl bg-white dark:bg-slate-800/90 border border-slate-200/90 dark:border-slate-800 hover:border-amber-500 dark:hover:border-amber-500 transition shadow-sm flex items-start gap-3 group"
        >
          <div className="w-8 h-8 rounded-lg bg-amber-100 text-amber-700 dark:bg-amber-950/70 dark:text-amber-300 flex items-center justify-center font-bold text-xs shrink-0 group-hover:scale-105 transition-transform">
            4 & 5
          </div>
          <div className="min-w-0">
            <div className="font-bold text-xs text-slate-800 dark:text-slate-100 flex items-center gap-1.5">
              <span>Auto Sync PPPoE</span>
              {autoSyncingAll && <Loader2 size={12} className="animate-spin text-amber-500" />}
            </div>
            <div className="text-[11px] text-slate-400 mt-0.5 truncate">
              Cocokkan Nama, Komentar, & MAC
            </div>
          </div>
        </div>
      </div>

      {/* ── Step 1 & 2: Active OLT Card & Scan Controller Banner ── */}
      <div className="bg-gradient-to-br from-slate-900 via-slate-900 to-indigo-950 text-white rounded-2xl p-5 shadow-xl border border-slate-800 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-2xl bg-violet-600/30 border border-violet-500/40 text-violet-300 flex items-center justify-center font-bold">
              <Server size={22} />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="text-xs font-bold uppercase tracking-wider text-violet-400">
                  Langkah 1 & 2: OLT Terpilih
                </span>
                {activeRouter && (
                  <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-indigo-500/20 text-indigo-300 border border-indigo-500/30 flex items-center gap-1">
                    <Router size={10} /> {activeRouter.name}
                  </span>
                )}
                {currentOlt && (
                  <span className="px-2 py-0.5 rounded text-[10px] font-bold uppercase bg-violet-500/20 text-violet-300 border border-violet-500/30">
                    {currentOlt.brand}
                  </span>
                )}
              </div>
              <h2 className="text-lg font-bold text-white mt-0.5">
                {currentOlt?.name || 'Belum Ada OLT'}
              </h2>
              <p className="text-xs font-mono text-slate-400">
                {currentOlt ? `${currentOlt.host}:${currentOlt.snmp_port} • Community: ${currentOlt.snmp_community} • ${currentOlt.pon_ports_count} Port PON` : 'Tambahkan OLT fisik Anda via SNMP'}
              </p>
            </div>
          </div>

          {/* OLT Selector & Actions */}
          <div className="flex flex-wrap items-center gap-2">
            {olts.length > 1 && (
              <select
                value={selectedOlt}
                onChange={(e) => {
                  setSelectedOlt(e.target.value)
                  setSelectedPonPort('')
                }}
                className="px-3 py-1.5 bg-slate-800/90 text-white text-xs rounded-xl border border-slate-700"
              >
                {olts.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name} ({o.brand.toUpperCase()})
                  </option>
                ))}
              </select>
            )}

            <button
              onClick={() => setOltModalOpen(true)}
              className="px-3 py-2 bg-slate-800/80 hover:bg-slate-700/80 text-slate-200 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition border border-slate-700"
            >
              <Plus size={14} className="text-violet-400" />
              Tambah OLT
            </button>

            <button
              onClick={handleTestOlt}
              disabled={testingOlt || !currentOlt}
              className="px-3.5 py-2 bg-slate-800 hover:bg-slate-700 text-white rounded-xl text-xs font-semibold flex items-center gap-1.5 transition border border-slate-700 disabled:opacity-50"
            >
              {testingOlt ? (
                <Loader2 size={13} className="animate-spin text-emerald-400" />
              ) : (
                <Signal size={13} className="text-emerald-400" />
              )}
              Cek Koneksi (SNMP)
            </button>

            <button
              onClick={handleScanOlt}
              disabled={scanningOlt || !currentOlt}
              className="px-4 py-2 bg-gradient-to-r from-violet-600 to-indigo-600 hover:from-violet-500 hover:to-indigo-500 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 shadow-lg shadow-violet-600/30 transition disabled:opacity-50"
            >
              {scanningOlt ? (
                <Loader2 size={14} className="animate-spin" />
              ) : (
                <Zap size={14} className="text-amber-300" />
              )}
              Scan ONU dari OLT
            </button>
          </div>
        </div>

        {/* Test Result Indicator */}
        {oltTestResult && (
          <div
            className={`p-2.5 rounded-xl text-xs flex items-center gap-2 border ${
              oltTestResult.reachable
                ? 'bg-emerald-950/60 text-emerald-300 border-emerald-800'
                : 'bg-rose-950/60 text-rose-300 border-rose-800'
            }`}
          >
            {oltTestResult.reachable ? <CheckCircle2 size={15} /> : <AlertCircle size={15} />}
            <span>
              <strong>{oltTestResult.reachable ? 'Koneksi Sukses (Online)' : 'Gagal Tersambung'}</strong>
              {oltTestResult.latency_ms && ` (${oltTestResult.latency_ms} ms)`} — {oltTestResult.details}
            </span>
          </div>
        )}

        {/* Step 2: Port Breakdown Pills */}
        <div className="pt-3 border-t border-slate-800/80 flex flex-wrap items-center gap-2">
          <span className="text-[11px] font-semibold text-slate-400 mr-1">
            Breakdown Port OLT:
          </span>

          <button
            onClick={() => setSelectedPonPort('')}
            className={`px-3 py-1 rounded-lg text-xs font-semibold transition ${
              selectedPonPort === ''
                ? 'bg-white text-slate-900 shadow'
                : 'bg-slate-800/80 text-slate-300 hover:bg-slate-700/80'
            }`}
          >
            Semua Port ({customers.length})
          </button>

          {Object.keys(ponPortBreakdown).length > 0 ? (
            Object.entries(ponPortBreakdown).map(([p, count]) => (
              <button
                key={p}
                onClick={() => setSelectedPonPort(p === selectedPonPort ? '' : p)}
                className={`px-3 py-1 rounded-lg text-xs font-semibold transition flex items-center gap-1.5 ${
                  selectedPonPort === p
                    ? 'bg-violet-500 text-white shadow'
                    : 'bg-slate-800/80 text-slate-300 hover:bg-slate-700/80'
                }`}
              >
                <span>{p}:</span>
                <span className="font-bold text-violet-300">{count} ONU</span>
              </button>
            ))
          ) : (
            <span className="text-xs text-slate-500 italic">
              Klik "Scan ONU dari OLT" untuk membaca port & ONU yang aktif.
            </span>
          )}
        </div>
      </div>

      {/* ── Summary Metric Cards ── */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3.5">
        <div className="bg-white dark:bg-slate-800/90 border border-slate-200/80 dark:border-slate-800 rounded-xl p-4 shadow-sm">
          <div className="flex items-center justify-between text-slate-400 mb-1">
            <span className="text-xs font-semibold">Total ONU Terdeteksi</span>
            <Users size={16} />
          </div>
          <div className="text-2xl font-bold text-slate-800 dark:text-white">
            {customers.length}
          </div>
          <p className="text-[11px] text-slate-400 mt-0.5">Unit ONU di OLT</p>
        </div>

        <div className="bg-white dark:bg-slate-800/90 border border-slate-200/80 dark:border-slate-800 rounded-xl p-4 shadow-sm">
          <div className="flex items-center justify-between text-emerald-500 mb-1">
            <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">Tersinkron PPPoE</span>
            <LinkIcon size={16} />
          </div>
          <div className="text-2xl font-bold text-emerald-600 dark:text-emerald-400">
            {customers.filter((c) => !!c.pppoe_username).length}
          </div>
          <p className="text-[11px] text-slate-400 mt-0.5">Tertaut ke MikroTik</p>
        </div>

        <div className="bg-white dark:bg-slate-800/90 border border-slate-200/80 dark:border-slate-800 rounded-xl p-4 shadow-sm">
          <div className="flex items-center justify-between text-amber-500 mb-1">
            <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">Belum Sync PPPoE</span>
            <Unlink size={16} />
          </div>
          <div className="text-2xl font-bold text-amber-600 dark:text-amber-400">
            {customers.filter((c) => !c.pppoe_username).length}
          </div>
          <p className="text-[11px] text-slate-400 mt-0.5">Perlu Action Sync</p>
        </div>

        <div className="bg-white dark:bg-slate-800/90 border border-slate-200/80 dark:border-slate-800 rounded-xl p-4 shadow-sm">
          <div className="flex items-center justify-between text-emerald-500 mb-1">
            <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">Redaman Normal</span>
            <CheckCircle2 size={16} />
          </div>
          <div className="text-2xl font-bold text-slate-800 dark:text-white">
            {stats.normal}
          </div>
          <p className="text-[11px] text-slate-400 mt-0.5">-14 s/d -24 dBm</p>
        </div>

        <div className="bg-white dark:bg-slate-800/90 border border-slate-200/80 dark:border-slate-800 rounded-xl p-4 shadow-sm col-span-2 lg:col-span-1">
          <div className="flex items-center justify-between text-rose-500 mb-1">
            <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">Kritis / LOS</span>
            <ShieldAlert size={16} />
          </div>
          <div className="text-2xl font-bold text-rose-600 dark:text-rose-400">
            {stats.critical + stats.los}
          </div>
          <p className="text-[11px] text-slate-400 mt-0.5">&lt; -27 dBm atau putus</p>
        </div>
      </div>

      {/* ── Step 3: Tampilkan List ONU Hasil Scan OLT ── */}
      <div className="bg-white dark:bg-slate-800/90 border border-slate-200/80 dark:border-slate-800 rounded-2xl shadow-sm overflow-hidden">
        {/* Table Filter Toolbar */}
        <div className="p-4 border-b border-slate-100 dark:border-slate-800 flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="relative flex-1 max-w-md">
            <Search className="absolute left-3.5 top-2.5 text-slate-400" size={16} />
            <input
              type="text"
              placeholder="Cari Port, ONU SN/MAC, Nama, atau Username PPPoE..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full pl-10 pr-4 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-800 dark:text-white focus:outline-none focus:ring-2 focus:ring-violet-500"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            {/* Filter PON Port */}
            <select
              value={selectedPonPort}
              onChange={(e) => setSelectedPonPort(e.target.value)}
              className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 font-semibold"
            >
              <option value="">Semua Port PON</option>
              {Object.keys(ponPortBreakdown).map((p) => (
                <option key={p} value={p}>
                  {p} ({ponPortBreakdown[p]})
                </option>
              ))}
            </select>

            {/* Filter Sync Status */}
            <select
              value={selectedSyncStatus}
              onChange={(e) => setSelectedSyncStatus(e.target.value)}
              className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 font-semibold"
            >
              <option value="">Semua Status Sync</option>
              <option value="synced">Tersinkron PPPoE</option>
              <option value="unsynced">Belum Sync PPPoE</option>
            </select>

            {/* Filter Signal Tier */}
            <select
              value={selectedTier}
              onChange={(e) => setSelectedTier(e.target.value)}
              className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 font-semibold"
            >
              <option value="">Semua Redaman</option>
              <option value="normal">Normal (Bagus)</option>
              <option value="warning">Waspada (Sedang)</option>
              <option value="critical">Kritis (Jelek)</option>
              <option value="los">LOS (Putus)</option>
            </select>
          </div>
        </div>

        {/* Master ONU Table */}
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-100 dark:border-slate-800 bg-slate-50/75 dark:bg-slate-900/40 text-slate-400 font-semibold uppercase text-[10px] tracking-wider">
                <th className="py-3 px-4">Port PON & ONU</th>
                <th className="py-3 px-4">Serial Number / MAC OLT</th>
                <th className="py-3 px-4">Redaman Optik (dBm)</th>
                <th className="py-3 px-4">Koneksi PPPoE MikroTik</th>
                <th className="py-3 px-4 text-right">Aksi Sinkronisasi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {loading ? (
                <tr>
                  <td colSpan={5} className="py-12 text-center text-slate-400">
                    <Loader2 size={24} className="animate-spin mx-auto mb-2 text-violet-500" />
                    Memuat data ONU dari OLT...
                  </td>
                </tr>
              ) : filteredCustomers.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-12 text-center text-slate-400">
                    <Server size={32} className="mx-auto mb-2 opacity-40" />
                    <p className="font-semibold text-slate-600 dark:text-slate-300 text-sm">
                      Belum ada ONU yang terdeteksi
                    </p>
                    <p className="text-xs text-slate-400 mt-1">
                      Klik tombol <strong>"Scan ONU dari OLT"</strong> di atas untuk memindai port OLT.
                    </p>
                  </td>
                </tr>
              ) : (
                filteredCustomers.map((c) => {
                  const opt = getOpticalTier(c.last_rx_power)
                  const isLinked = !!c.pppoe_username

                  return (
                    <tr
                      key={c.id}
                      className="hover:bg-slate-50/80 dark:hover:bg-slate-700/30 transition-colors"
                    >
                      {/* Port & ONU */}
                      <td className="py-3 px-4">
                        <div className="flex items-center gap-2">
                          <span className="px-2 py-0.5 rounded-md font-mono text-[11px] font-bold bg-violet-100 text-violet-800 dark:bg-violet-950/60 dark:text-violet-300 border border-violet-200 dark:border-violet-900">
                            {c.pon_port || 'PON 1'}:{c.onu_id || 1}
                          </span>
                          <div>
                            <div className="font-bold text-slate-800 dark:text-slate-100">
                              {c.name || `ONU ${c.pon_port} #${c.onu_id}`}
                            </div>
                            <div className="text-[10px] text-slate-400">
                              Model: {c.onu_model || 'ONT-GE'} • {c.olt_name || 'OLT Sentral'}
                            </div>
                          </div>
                        </div>
                      </td>

                      {/* Serial Number / MAC */}
                      <td className="py-3 px-4">
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono font-semibold text-slate-800 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 px-2 py-0.5 rounded border border-slate-200 dark:border-slate-700">
                            {c.onu_sn || '-'}
                          </span>
                          {c.onu_sn && (
                            <button
                              onClick={() => {
                                navigator.clipboard.writeText(c.onu_sn)
                                alert(`Serial ${c.onu_sn} disalin ke clipboard!`)
                              }}
                              className="text-slate-400 hover:text-slate-600 p-0.5"
                              title="Salin Serial Number"
                            >
                              <Copy size={12} />
                            </button>
                          )}
                        </div>
                      </td>

                      {/* Optical Power Telemetry */}
                      <td className="py-3 px-4">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-xs font-bold text-slate-800 dark:text-slate-200">
                            {c.last_optical_status === 'los' || Number(c.last_rx_power) <= -35
                              ? 'LOS (-inf)'
                              : c.last_rx_power !== null && c.last_rx_power !== undefined && Number(c.last_rx_power) <= 0
                              ? `${Number(c.last_rx_power).toFixed(2)} dBm`
                              : '-'}
                          </span>
                          <span className={`px-2 py-0.5 rounded text-[10px] font-bold border ${opt.badgeClass}`}>
                            {opt.label}
                          </span>
                        </div>
                        <div className="mt-1 text-[10px] text-slate-400 flex items-center gap-1.5">
                          <span>
                            TX: {c.last_tx_power !== null && c.last_tx_power !== undefined && Number(c.last_tx_power) > -30
                              ? `${Number(c.last_tx_power).toFixed(2)} dBm`
                              : '-'}
                          </span>
                          <span>•</span>
                          <span>
                            Jarak: {c.last_distance !== null && c.last_distance !== undefined && Number(c.last_distance) > 0
                              ? (Number(c.last_distance) < 1
                                  ? `${Math.round(Number(c.last_distance) * 1000)} m`
                                  : `${Number(c.last_distance).toFixed(2)} km`)
                              : '-'}
                          </span>
                        </div>
                      </td>

                      {/* PPPoE MikroTik Connection */}
                      <td className="py-3 px-4">
                        {isLinked ? (
                          <div>
                            <div className="flex items-center gap-1.5">
                              <span className="font-mono text-xs font-bold text-slate-800 dark:text-slate-200">
                                {c.pppoe_username}
                              </span>
                              {c.is_pppoe_online ? (
                                <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" title="PPPoE Online" />
                              ) : (
                                <span className="w-2 h-2 rounded-full bg-slate-400" title="PPPoE Offline" />
                              )}
                            </div>
                            <div className="mt-0.5 flex items-center gap-1.5 flex-wrap">
                              {c.is_pppoe_online ? (
                                <span className="px-1.5 py-0.2 rounded text-[10px] font-bold bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300 border border-emerald-200">
                                  {c.pppoe_ip || 'Online'}
                                </span>
                              ) : (
                                <span className="px-1.5 py-0.2 rounded text-[10px] font-medium bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                                  Offline
                                </span>
                              )}
                              <span className="text-[11px] text-slate-400">• {c.package_name || '20M'}</span>
                            </div>
                          </div>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-semibold bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-400 border border-amber-200/60 dark:border-amber-900/40">
                            Belum Sync PPPoE
                          </span>
                        )}
                      </td>

                      {/* Step 4 & 5: Action Sync PPPoE */}
                      <td className="py-3 px-4 text-right">
                        <div className="flex items-center justify-end gap-1.5">
                          {/* Sync PPPoE Button */}
                          <button
                            onClick={() => setSyncTargetCustomer(c)}
                            className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1 shadow-sm transition ${
                              isLinked
                                ? 'bg-slate-100 hover:bg-slate-200 dark:bg-slate-700 dark:hover:bg-slate-600 text-slate-700 dark:text-slate-200'
                                : 'bg-gradient-to-r from-violet-600 to-indigo-600 hover:from-violet-700 hover:to-indigo-700 text-white shadow-violet-500/20'
                            }`}
                            title={isLinked ? 'Ubah tautan PPPoE' : 'Tautkan ONU ini ke akun PPPoE MikroTik'}
                          >
                            <LinkIcon size={12} />
                            {isLinked ? 'Edit Sync' : 'Sync PPPoE'}
                          </button>

                          {/* Quick single optical check */}
                          <button
                            onClick={() => handleCheckOpticalSingle(c.id)}
                            disabled={checkingSingleId === c.id}
                            className="p-1.5 rounded-lg text-slate-400 hover:text-violet-600 hover:bg-slate-100 dark:hover:bg-slate-800 transition"
                            title="Cek Redaman Optik Live"
                          >
                            {checkingSingleId === c.id ? (
                              <Loader2 size={13} className="animate-spin text-violet-600" />
                            ) : (
                              <Activity size={13} />
                            )}
                          </button>

                          {/* Delete row */}
                          <button
                            onClick={() => handleDeleteCustomer(c.id, c.name || `ONU ${c.pon_port} #${c.onu_id}`)}
                            className="p-1.5 rounded-lg text-slate-400 hover:text-rose-500 hover:bg-slate-100 dark:hover:bg-slate-800 transition"
                            title="Hapus dari daftar"
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  )
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* ── Modals: Step 1. Kelola OLT ── */}
      <OltManagementModal
        isOpen={oltModalOpen}
        onClose={() => setOltModalOpen(false)}
        olts={olts}
        onReload={loadData}
        routers={routers}
        activeRouterId={activeRouterId}
      />

      {/* ── Modals: GenieACS TR-069 Integration ── */}
      <GenieAcsModal
        isOpen={genieAcsModalOpen}
        onClose={() => setGenieAcsModalOpen(false)}
        onSyncComplete={loadData}
      />

      {/* ── Modals: Step 4 & 5. Sync PPPoE ke MikroTik ── */}
      <SyncOnuToPppoeModal
        isOpen={!!syncTargetCustomer}
        onClose={() => setSyncTargetCustomer(null)}
        customer={syncTargetCustomer}
        secrets={secrets}
        activeSessions={activeSessions}
        onSyncSuccess={loadData}
      />

      {/* ── Modals: Preview & Konfirmasi Auto-Sync PPPoE ── */}
      <SyncPreviewModal
        isOpen={syncPreviewOpen}
        onClose={() => setSyncPreviewOpen(false)}
        previewData={syncPreviewData}
        onRefresh={handleAutoSyncAll}
        refreshing={autoSyncingAll}
        onApplySuccess={loadData}
      />
    </div>
  )
}
