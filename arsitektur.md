# Arsitektur Mikrotik Dashboard

## Diagram Arsitektur
```mermaid
graph TD
    Client[Client / Internet<br/>(Browser, Mobile, Other)] -- HTTPS --> CF[Cloudflare<br/>(Cloudflare Tunnel)]
    CF -.->|Encrypted Tunnel| Nginx[Nginx<br/>(Reverse Proxy)]
    
    subgraph VM [Home Server VM<br/>(Ubuntu)]
        Nginx --> Docker[Docker<br/>(Backend Services)]
        subgraph Docker
            direction LR
            Auth[auth-service<br/>(API)]
            User[user-service<br/>(API)]
            Other[other-service<br/>(API)]
        end
        Docker --> Storage[(Volume / Mount<br/>Data, Logs, etc)]
    end

    %% Routing Table
    subgraph Routing [Route via Nginx]
        direction TB
        R1[/api/auth -> auth-service/]
        R2[/api/user -> user-service/]
        R3[/api/other -> other-service/]
    end
    Nginx -.-> Routing
```

## Alur Koneksi
1. Client mengakses domain melalui HTTPS.
2. Cloudflare menerima request dan meneruskan melalui tunnel ke VM.
3. Cloudflare Tunnel menghubungkan ke Nginx.
4. Nginx meneruskan request ke container backend melalui path.
5. Backend service di Docker merespons.

## Keterangan
| Komponen | Deskripsi |
| :--- | :--- |
| 🌐 Domain | Mengarah ke Cloudflare |
| ✅ TLS/SSL | Dikelola oleh Cloudflare |
| 🔒 Credentials | Disimpan aman, tidak ditampilkan |
| 🖥️ VM/Server | Ubuntu, resource sesuai kebutuhan |
| 🐳 Docker | Menjalankan container backend |
| 🗄️ Database | Volume/Mount dikonfigurasi sesuai kebutuhan |

## Catatan
- Port, domain, dan credential disamarkan demi keamanan.
- Pastikan firewall, security group, dan konfigurasi Cloudflare sesuai kebutuhan.
- Gunakan HTTPS dan proteksi tambahan (mis. rate limiting, WAF) sesuai kebutuhan.
- Untuk produksi, pertimbangkan monitoring, backup, dan logging.
