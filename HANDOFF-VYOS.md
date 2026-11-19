# Handoff & Dokumentasi: VyOS accel-ppp PPPoE Server + RADIUS + Isolir

Dokumentasi kumulatif per sesi implementasi dan perbaikan VyOS BRAS/PPPoE Server, L2TP Client, RADIUS Billing, dan Isolir Redirect.
Terakhir diperbarui: 18 Nov 2026 (WIB). Seluruh secret/password sengaja disamarkan menggunakan placeholder (`<SECRET-RADIUS>`, `<PASSWORD-L2TP>`).

---

## 1. Topologi Jaringan & Peran Interface

### A. Lingkungan Produksi (Proxmox - VM 124)
- **Host Proxmox:** Node `pve` (192.168.8.2), VMID 124 (`vyos`, 2 vCPU, 2 GB RAM).
- **Interface Uplink (`eth0`):** Bridge `vmbr0`, IP 192.168.8.108/24 (Gateway 192.168.8.1 MikroTik ether8-DELL).
- **Interface Downlink (`eth1`):** Bridge `vmbr1` (tag=87, VLAN dilepas Proxmox, VyOS menerima untagged). Terhubung ke OLT / MikroTik AYN-RO-DIST-01.
- **Tunnel L2TP Client (`ppp1000`):** Menyambung ke server VPN billing `115.69.222.132` via `xl2tpd`.
- **Rute Private RADIUS:** `103.228.237.114/32` dan `103.228.237.115/32` dilewatkan via interface `ppp1000`.

### B. Lingkungan Lab (VirtualBox di Laptop Linux Mint)
- **Host:** Linux Mint 22.1 (Ryzen 5 5500U).
- **Adapter 1 (NAT):** Interface `eth0` (IP DHCP `10.0.2.15/24`). Port forwarding SSH host `127.0.0.1:2222` -> guest `22`.
- **Adapter 2 (Bridged ke `enp1s0.20`, Promiscuous: Allow All):** Interface `eth1` (IP `10.0.40.1/24`). Karena host Linux Mint sudah membuat sub-interface `enp1s0.20`, tag VLAN 20 sudah dilepas oleh host sehingga di dalam VyOS traffic diterima sebagai **untagged di `eth1`**.
- **MikroTik Lab (gx4):**
  - `ether5`: Trunk hybrid ke laptop (untagged = uplink internet, tagged VLAN 20 = downlink PPPoE).
  - `ether4`: Access port untagged untuk TP-Link (tidak support VLAN), dimasukkan ke bridge `bridge-vlan20` bersama sub-interface `vlan20-ether5`.

---

## 2. Solusi Masalah Kunci yang Ditemukan (Troubleshooting Log)

1. **Rate-limit Kosong di `show pppoe-server sessions`:**
   - *Penyebab:* Vendor RADIUS di VyOS peka huruf besar-kecil (*case-sensitive*). Sebelumnya tertulis huruf kecil `mikrotik`, yang benar adalah `Mikrotik` (huruf M besar).
   - *Solusi:* Set `vendor 'Mikrotik'`, `attribute 'Mikrotik-Rate-Limit'`, dan `rate-limit enable`. Perubahan aktif saat pelanggan dial ulang.

2. **Error Validasi Range IP Pool `/22` di VyOS:**
   - *Penyebab:* Validator CLI VyOS mewajibkan nilai dalam satu baris `range` berada dalam satu subnet `/24` yang sama (tidak boleh melintasi `/24`).
   - *Solusi:* Rentang `/22` dipecah menjadi 4 baris `range` per `/24` (VyOS mendukung *multi-value* pada leaf `range`).

3. **Alokasi IP `192.168.88.2` pada Akun Expired:**
   - *Penyebab:* Ada sisa konfigurasi range lama `192.168.88.2-192.168.88.254` di dalam `expired-pool-smb`. Karena accel-ppp memilih range pertama, user mendapat 88.2.
   - *Solusi:* Menghapus range `192.168.88.x` dari pool `expired-pool-smb`.

4. **Koneksi SSH VirtualBox Ditolak / Tidak Ada IP:**
   - *Penyebab:* Interface `eth0` di VyOS belum diset DHCP, dan kunci SSH lama di host `known_hosts:44` menyebabkan *host identification changed*.
   - *Solusi:* Set `eth0 address 'dhcp'`, dan jalankan `ssh-keygen -f "$HOME/.ssh/known_hosts" -R "[127.0.0.1]:2222"` di laptop host.

5. **Modul Kernel L2TP di Linux 6.x:**
   - *Penyebab:* Modul kernel lawas `pppol2tp` sudah tidak ada di kernel 6.x (digantikan oleh `l2tp_ppp`).
   - *Solusi:* Memperbarui skrip bootup agar memuat modul `l2tp_ppp` saja.

6. **PADI Dial Tidak Masuk pada `eth1.20` di VirtualBox:**
   - *Penyebab:* VirtualBox di-bridge ke `enp1s0.20` yang sudah melepas tag VLAN di level host OS.
   - *Solusi:* PPPoE server di VyOS diarahkan ke `eth1` (bukan `eth1.20`).

---

## 3. Konfigurasi Sistem L2TP Client Mandiri (Persistent)

### `/config/l2tp/xl2tpd.conf`
```ini
[global]
port = 1701

[lac l2tp-dwifi]
lns = 115.69.222.132
ppp debug = yes
pppoptfile = /config/l2tp/options.l2tp-dwifi
length bit = yes
autodial = yes
redial = yes
redial timeout = 15
max redials = 9999
```

### `/config/l2tp/options.l2tp-dwifi` (chmod 600)
```ini
unit 1000
name "0968619@rzgpon"
password "<PASSWORD-L2TP>"
remotename l2tp-dwifi
ipparam l2tp-dwifi
require-mschap-v2
refuse-eap
refuse-pap
refuse-chap
refuse-mschap
persist
maxfail 0
holdoff 5
lcp-echo-interval 15
lcp-echo-failure 4
nodefaultroute
noauth
```

### `/config/l2tp/ip-up-radius` (chmod +x)
```bash
#!/bin/bash
if [ "$PPP_IPPARAM" = "l2tp-dwifi" ]; then
    ip route replace 103.228.237.114/32 dev "$PPP_IFACE"
    ip route replace 103.228.237.115/32 dev "$PPP_IFACE"
    ip link set dev "$PPP_IFACE" mtu 1400
fi
```

### `/config/scripts/vyos-postconfig-bootup.script` (chmod +x)
```sh
#!/bin/sh
modprobe l2tp_ppp
mkdir -p /etc/xl2tpd /etc/ppp/ip-up.d
cp /config/l2tp/xl2tpd.conf /etc/xl2tpd/xl2tpd.conf
ln -sf /config/l2tp/ip-up-radius /etc/ppp/ip-up.d/99-radius-route
systemctl restart xl2tpd

# Auto-start Isolir Redirector Service
cp /config/scripts/isolir-redirect.service /etc/systemd/system/isolir-redirect.service 2>/dev/null || true
systemctl daemon-reload
systemctl restart isolir-redirect.service
```

---

## 4. Konfigurasi Lengkap VyOS (CLI)

```text
# --- SYSTEM & DNS ---
set system name-server '8.8.8.8'
set system name-server '1.1.1.1'
set service ssh port '22'

# --- INTERFACES ---
set interfaces ethernet eth0 address 'dhcp'
set interfaces ethernet eth0 description 'WAN-UPLINK-MANAGEMENT'

set interfaces ethernet eth1 address '10.0.40.1/24'
set interfaces ethernet eth1 description 'PPPOE-DOWNLINK-VLAN20-HOST'

# --- IP POOLS (PECAH PER /24) ---
# Pool Expired (Isolir: 10.0.40.2 s/d 10.0.43.254)
set service pppoe-server client-ip-pool expired-pool-smb range '10.0.40.2-10.0.40.254'
set service pppoe-server client-ip-pool expired-pool-smb range '10.0.41.1-10.0.41.254'
set service pppoe-server client-ip-pool expired-pool-smb range '10.0.42.1-10.0.42.254'
set service pppoe-server client-ip-pool expired-pool-smb range '10.0.43.1-10.0.43.254'

# Pool Default (Aktif: 10.0.44.2 s/d 10.0.47.254)
set service pppoe-server client-ip-pool default-pool-smb range '10.0.44.2-10.0.44.254'
set service pppoe-server client-ip-pool default-pool-smb range '10.0.45.1-10.0.45.254'
set service pppoe-server client-ip-pool default-pool-smb range '10.0.46.1-10.0.46.254'
set service pppoe-server client-ip-pool default-pool-smb range '10.0.47.1-10.0.47.254'
set service pppoe-server default-pool 'default-pool-smb'

# --- PPPOE SERVER ---
set service pppoe-server interface 'eth1'
set service pppoe-server access-concentrator 'VYOS-BRAS'
set service pppoe-server gateway-address '10.0.40.1'
set service pppoe-server name-server '8.8.8.8'
set service pppoe-server ppp-options mppe 'deny'

# --- RADIUS AUTHENTICATION & SHAPER ---
set service pppoe-server authentication mode 'radius'
set service pppoe-server authentication radius server 103.228.237.114 key '<SECRET-RADIUS>'
set service pppoe-server authentication radius server 103.228.237.115 key '<SECRET-RADIUS>'
set service pppoe-server authentication radius nas-identifier 'VYOS-BRAS'
set service pppoe-server authentication radius accounting-interim-interval '60'
set service pppoe-server authentication radius dynamic-author server '0.0.0.0'
set service pppoe-server authentication radius dynamic-author port '3799'
set service pppoe-server authentication radius dynamic-author key '<SECRET-RADIUS>'

# Rate-limit vendor MikroTik
set service pppoe-server authentication radius rate-limit enable
set service pppoe-server authentication radius rate-limit vendor 'Mikrotik'
set service pppoe-server authentication radius rate-limit attribute 'Mikrotik-Rate-Limit'

# --- NAT MASQUERADE PELANGGAN AKTIF ---
set nat source rule 100 outbound-interface name 'eth0'
set nat source rule 100 source address '10.0.44.0/22'
set nat source rule 100 translation address 'masquerade'
```

---

## 5. Fitur Isolir Mandiri di VyOS (HTTP 302 Redirect ke `isolir.dwifi.id`)

### A. Skrip Python Redirector (`/config/scripts/isolir-redirect.py`)
```python
import http.server
import socketserver

PORT = 8080
TARGET_URL = "http://isolir.dwifi.id"

class RedirectHandler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(302)
        self.send_header("Location", TARGET_URL)
        self.send_header("Connection", "close")
        self.end_headers()
    def do_HEAD(self):
        self.do_GET()
    def log_message(self, format, *args):
        pass

with socketserver.TCPServer(("", PORT), RedirectHandler) as httpd:
    httpd.serve_forever()
```

### B. Service Systemd (`/etc/systemd/system/isolir-redirect.service`)
```ini
[Unit]
Description=Isolir HTTP Redirector
After=network.target

[Service]
ExecStart=/usr/bin/python3 /config/scripts/isolir-redirect.py
Restart=always
User=nobody

[Install]
WantedBy=multi-user.target
```

### C. Konfigurasi Firewall & NAT Isolir di VyOS CLI
```text
# 1. Izinkan DNS untuk pelanggan expired
set nat source rule 105 outbound-interface name 'eth0'
set nat source rule 105 source address '10.0.40.0/22'
set nat source rule 105 destination port '53'
set nat source rule 105 protocol 'udp'
set nat source rule 105 translation address 'masquerade'

# 2. Izinkan akses hanya ke IP server isolir.dwifi.id
set nat source rule 106 outbound-interface name 'eth0'
set nat source rule 106 source address '10.0.40.0/22'
set nat source rule 106 destination address '<IP-ISOLIR>'
set nat source rule 106 translation address 'masquerade'

# 3. Bypass jika paket sudah mengarah langsung ke IP isolir
set nat destination rule 10 description 'BYPASS-DIRECT-ISOLIR'
set nat destination rule 10 source address '10.0.40.0/22'
set nat destination rule 10 destination address '<IP-ISOLIR>'
set nat destination rule 10 exclude

# 4. Belokkan seluruh port 80 expired ke port 8080 redirector VyOS
set nat destination rule 20 description 'REDIRECT-ISOLIR-HTTP'
set nat destination rule 20 source address '10.0.40.0/22'
set nat destination rule 20 protocol 'tcp'
set nat destination rule 20 destination port '80'
set nat destination rule 20 translation address '10.0.40.1'
set nat destination rule 20 translation port '8080'
```

---

## 6. Integrasi TP-Link (Non-VLAN) di MikroTik `gx4`
Untuk menghubungkan router client non-VLAN (seperti TP-Link) di `ether4` agar dial PPPoE ke server VyOS via VLAN 20:

```routeros
# Buat VLAN 20 di ether5 (trunk ke laptop)
/interface vlan add name=vlan20-ether5 vlan-id=20 interface=ether5

# Buat bridge khusus VLAN 20
/interface bridge add name=bridge-vlan20

# Lepas ether4 dari bridge utama
/interface bridge port remove [find interface=ether4]

# Masukkan ether4 dan vlan20-ether5 ke bridge-vlan20
/interface bridge port add bridge=bridge-vlan20 interface=ether4
/interface bridge port add bridge=bridge-vlan20 interface=vlan20-ether5
```

---

## 7. Perintah Monitoring & Verifikasi Operasional
```bash
# Cek sesi PPPoE aktif & rate-limit
show pppoe-server sessions

# Cek status interface tunnel L2TP
ip -br addr show ppp1000

# Cek rute routing ke RADIUS
ip route | grep 103.228

# Pantau proses autentikasi dan dial secara real-time
sudo journalctl -u accel-ppp@pppoe -f

# Pantau paket PADI/PADO PPPoE masuk
sudo tcpdump -i eth1 -n -e pppoed
```
