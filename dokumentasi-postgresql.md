# Dokumentasi PostgreSQL - Perintah & Panduan Lengkap

## Konfigurasi Proyek MIMO.SA

---

## Daftar Isi

0. [Konfigurasi PostgreSQL Proyek MIMO.SA](#0-konfigurasi-postgresql-proyek-mimosa)
1. [Instalasi PostgreSQL](#1-instalasi-postgresql)
2. [Masuk ke PostgreSQL](#2-masuk-ke-postgresql)
3. [Manajemen User / Role](#3-manajemen-user--role)
4. [Manajemen Database](#4-manajemen-database)
5. [Manajemen Tabel](#5-manajemen-tabel)
6. [CRUD (Insert, Select, Update, Delete)](#6-crud-insert-select-update-delete)
7. [Hak Akses / Privileges](#7-hak-akses--privileges)
8. [Backup & Restore](#8-backup--restore)
9. [Monitoring & Info Sistem](#9-monitoring--info-sistem)
10. [Konfigurasi Penting](#10-konfigurasi-penting)
11. [Perintah psql yang Sering Dipakai](#11-perintah-psql-yang-sering-dipakai)
12. [Troubleshooting](#12-troubleshooting)

---

## 0. Konfigurasi PostgreSQL Proyek MIMO.SA

### Arsitektur Database

Proyek ini menggunakan **PostgreSQL 16 Alpine** via Docker. Database diakses oleh backend FastAPI menggunakan **psycopg2** dengan connection pool (2-10 koneksi).

### Credential & Port Summary

#### Mode Development (Lokal)

| Komponen | Detail |
|---|---|
| **Database Host** | `localhost` |
| **Database Port** | `5432` |
| **Database Name** | `mikrotik` |
| **Database User** | `mikrotik` |
| **Database Password** | `mikrotik_secret` |
| **DATABASE_URL** | `postgresql://mikrotik:mikrotik_secret@localhost:5432/mikrotik` |
| **Backend Port** | `8000` |
| **Frontend Dev Port** | `5173` (Vite dev server) |
| **pgAdmin Port** | `5050` |

#### Mode Production (Docker Compose)

| Komponen | Detail |
|---|---|
| **Database Host** | `db` (nama service Docker) |
| **Database Port** | `5432` (internal Docker network, tidak di-expose keluar) |
| **Database Name** | `mikrotik` |
| **Database User** | `mikrotik` |
| **Database Password** | `mikrotik_secret` (default, bisa override via `DB_PASSWORD`) |
| **DATABASE_URL** | `postgresql://mikrotik:mikrotik_secret@db:5432/mikrotik` |
| **Backend Port** | `8000` (internal, di-proxy Nginx) |
| **Frontend / Nginx** | `80` (exposed ke host) |
| **pgAdmin** | `5050` (exposed ke host) |

### Credential Aplikasi

| Service | Username / Email | Password |
|---|---|---|
| **Login Dashboard** | `admin` | `admin` |
| **PostgreSQL** | `mikrotik` | `mikrotik_secret` |
| **pgAdmin** | `admin@mimosa.com` | `admin123` |
| **JWT Secret** | — | `supersecretkey123changeme` |

> **PENTING**: Ganti semua credential default ini untuk production!

### Environment Variables (Backend `.env`)

```env
# Koneksi MikroTik (fallback, bisa diatur dari dashboard)
MIKROTIK_HOST=192.168.88.1
MIKROTIK_USER=admin
MIKROTIK_PASSWORD=
MIKROTIK_PORT=8728

# CORS (untuk development)
CORS_ORIGINS=http://localhost:5173

# PostgreSQL
DATABASE_URL=postgresql://mikrotik:mikrotik_secret@db:5432/mikrotik
```

### Environment Variables Override (docker-compose.yml)

```env
# Override password PostgreSQL (opsional)
DB_PASSWORD=mikrotik_secret

# Override pgAdmin credential (opsional)
PGADMIN_EMAIL=admin@mimosa.com
PGADMIN_PASSWORD=admin123

# Override JWT Secret (WAJIB ganti untuk production)
JWT_SECRET=supersecretkey123changeme
```

> Untuk override, buat file `.env` di root proyek (sejajar `docker-compose.yml`) dengan variabel di atas.

### Skema Database (PostgreSQL)

```sql
CREATE TABLE users (
    id              SERIAL PRIMARY KEY,
    username        VARCHAR(100) UNIQUE NOT NULL,
    hashed_password TEXT NOT NULL,
    role            VARCHAR(20) DEFAULT 'user',
    created_at      TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE router_configs (
    id       SERIAL PRIMARY KEY,
    user_id  INTEGER NOT NULL REFERENCES users(id),
    name     VARCHAR(100) NOT NULL DEFAULT 'Router 1',
    host     VARCHAR(255) NOT NULL DEFAULT '192.168.88.1',
    username VARCHAR(100) NOT NULL DEFAULT 'admin',
    password TEXT NOT NULL DEFAULT '',
    port     INTEGER NOT NULL DEFAULT 8728
);
```

### Cara Akses Database

#### Via Docker (Rekomendasi)

```bash
# Masuk ke container PostgreSQL
docker exec -it mikrotik-db psql -U mikrotik -d mikrotik

# Atau dari host (jika port di-expose)
psql -h localhost -U mikrotik -d mikrotik -p 5432
```

#### Via pgAdmin (Web UI)

1. Buka browser: `http://localhost:5050`
2. Login: `admin@mimosa.com` / `admin123`
3. Add New Server:
   - **Name**: `MIMO.SA`
   - **Host**: `db` (jika pgAdmin di Docker) atau `localhost` (jika pgAdmin di host)
   - **Port**: `5432`
   - **Username**: `mikrotik`
   - **Password**: `mikrotik_secret`
   - **Database**: `mikrotik`

### Cara Menjalankan

#### Development

```bash
# 1. Jalankan PostgreSQL & pgAdmin via Docker
docker compose up db pgadmin -d

# 2. Jalankan backend (terminal 1)
cd backend
source .venv/bin/activate
# Set DATABASE_URL ke localhost karena akses dari host
DATABASE_URL=postgresql://mikrotik:mikrotik_secret@localhost:5432/mikrotik \
uvicorn app.main:app --host 0.0.0.0 --port 8000 --reload

# 3. Jalankan frontend (terminal 2)
cd frontend
npm run dev
# Akses di http://localhost:5173
```

#### Production (Docker Compose)

```bash
# Jalankan semua service
docker compose up -d

# Cek status
docker compose ps

# Lihat log
docker compose logs -f backend
docker compose logs -f db

# Stop semua
docker compose down

# Stop dan hapus volume database (RESET DATA)
docker compose down -v
```

### Port Summary

```
┌─────────────────────────────────────────────────────┐
│                    HOST / BROWSER                     │
│                                                       │
│   http://localhost        → Frontend (Nginx)    :80   │
│   http://localhost:5050   → pgAdmin             :5050 │
│   http://localhost:5173   → Vite Dev Server      :5173│
│   http://localhost:8000   → Backend (dev only)   :8000│
└──────────┬────────────────────────────────────────────┘
           │ Docker Network (app-network)
           │
    ┌──────┴──────────────────────────────────────┐
    │  db:5432        → PostgreSQL (internal)      │
    │  backend:8000   → FastAPI/Gunicorn (internal) │
    │  frontend:80    → Nginx (exposed :80)        │
    │  pgadmin:80     → pgAdmin (exposed :5050)    │
    └─────────────────────────────────────────────┘
```

### Mengubah Credential untuk Production

1. Buat file `.env` di root proyek:

```env
DB_PASSWORD=password_postgresql_yang_kuat
PGADMIN_EMAIL=email_admin@domain.com
PGADMIN_PASSWORD=password_pgadmin_yang_kuat
JWT_SECRET=random-string-minimal-32-karakter
```

2. Update `DATABASE_URL` di `backend/.env`:

```env
DATABASE_URL=postgresql://mikrotik:password_postgresql_yang_kuat@db:5432/mikrotik
```

3. Restart:

```bash
docker compose down && docker compose up -d
```

---

## 1. Instalasi PostgreSQL

### Debian / Ubuntu

```bash
sudo apt update
sudo apt install -y postgresql postgresql-contrib
```

### Cek status service

```bash
sudo systemctl status postgresql
sudo systemctl start postgresql
sudo systemctl enable postgresql
```

### Cek versi

```bash
psql --version
```

---

## 2. Masuk ke PostgreSQL

### Masuk sebagai user `postgres` (default superuser)

```bash
sudo -u postgres psql
```

### Masuk ke database tertentu

```bash
sudo -u postgres psql -d nama_database
```

### Masuk dengan user dan host tertentu

```bash
psql -U nama_user -h localhost -d nama_database -p 5432
```

### Keluar dari psql

```sql
\q
```

---

## 3. Manajemen User / Role

### Cek semua user / role

```sql
\du
```

Atau dengan query:

```sql
SELECT usename, usecreatedb, usesuper, valuntil FROM pg_user;
```

Atau lebih detail:

```sql
SELECT rolname, rolsuper, rolcreatedb, rolcreaterole, rolcanlogin
FROM pg_roles
ORDER BY rolname;
```

### Buat user baru

```sql
CREATE USER nama_user WITH PASSWORD 'password_kuat';
```

### Buat user dengan hak CREATE DATABASE

```sql
CREATE USER nama_user WITH PASSWORD 'password_kuat' CREATEDB;
```

### Buat superuser

```sql
CREATE USER nama_user WITH PASSWORD 'password_kuat' SUPERUSER;
```

### Ubah password user

```sql
ALTER USER nama_user WITH PASSWORD 'password_baru';
```

### Beri hak superuser ke user yang sudah ada

```sql
ALTER USER nama_user WITH SUPERUSER;
```

### Cabut hak superuser

```sql
ALTER USER nama_user WITH NOSUPERUSER;
```

### Hapus user

```sql
DROP USER nama_user;
```

### Hapus user beserta object yang dimilikinya

```sql
-- Pindahkan ownership dulu
REASSIGN OWNED BY nama_user TO postgres;
DROP OWNED BY nama_user;
DROP USER nama_user;
```

### Cek user yang sedang login / aktif

```sql
SELECT pid, usename, application_name, client_addr, state, query
FROM pg_stat_activity;
```

---

## 4. Manajemen Database

### Cek semua database

```sql
\l
```

Atau:

```sql
SELECT datname, datdba, encoding, datcollate FROM pg_database;
```

### Buat database

```sql
CREATE DATABASE nama_database;
```

### Buat database dengan owner tertentu

```sql
CREATE DATABASE nama_database OWNER nama_user;
```

### Pindah ke database lain (dalam psql)

```sql
\c nama_database
```

### Hapus database

```sql
DROP DATABASE nama_database;
```

### Hapus database (paksa disconnect semua koneksi)

```sql
-- Putuskan semua koneksi ke database
SELECT pg_terminate_backend(pid)
FROM pg_stat_activity
WHERE datname = 'nama_database' AND pid <> pg_backend_pid();

-- Lalu hapus
DROP DATABASE nama_database;
```

### Rename database

```sql
ALTER DATABASE nama_lama RENAME TO nama_baru;
```

### Cek ukuran database

```sql
SELECT pg_database.datname,
       pg_size_pretty(pg_database_size(pg_database.datname)) AS size
FROM pg_database
ORDER BY pg_database_size(pg_database.datname) DESC;
```

---

## 5. Manajemen Tabel

### Cek semua tabel di database aktif

```sql
\dt
```

Atau:

```sql
SELECT tablename FROM pg_tables WHERE schemaname = 'public';
```

### Lihat struktur tabel

```sql
\d nama_tabel
```

Lebih detail:

```sql
\d+ nama_tabel
```

### Buat tabel

```sql
CREATE TABLE users (
    id SERIAL PRIMARY KEY,
    username VARCHAR(100) UNIQUE NOT NULL,
    email VARCHAR(255) UNIQUE NOT NULL,
    password TEXT NOT NULL,
    is_active BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
```

### Tambah kolom

```sql
ALTER TABLE nama_tabel ADD COLUMN nama_kolom VARCHAR(100);
```

### Ubah tipe kolom

```sql
ALTER TABLE nama_tabel ALTER COLUMN nama_kolom TYPE TEXT;
```

### Rename kolom

```sql
ALTER TABLE nama_tabel RENAME COLUMN nama_lama TO nama_baru;
```

### Hapus kolom

```sql
ALTER TABLE nama_tabel DROP COLUMN nama_kolom;
```

### Rename tabel

```sql
ALTER TABLE nama_lama RENAME TO nama_baru;
```

### Hapus tabel

```sql
DROP TABLE nama_tabel;
```

### Hapus tabel jika ada (aman)

```sql
DROP TABLE IF EXISTS nama_tabel;
```

### Kosongkan data tabel (tanpa hapus struktur)

```sql
TRUNCATE TABLE nama_tabel;
```

### Truncate dan reset auto-increment (SERIAL)

```sql
TRUNCATE TABLE nama_tabel RESTART IDENTITY;
```

### Cek ukuran tabel

```sql
SELECT relname AS table_name,
       pg_size_pretty(pg_total_relation_size(relid)) AS total_size
FROM pg_catalog.pg_statio_user_tables
ORDER BY pg_total_relation_size(relid) DESC;
```

---

## 6. CRUD (Insert, Select, Update, Delete)

### INSERT

```sql
INSERT INTO users (username, email, password)
VALUES ('yusuf', 'yusuf@email.com', 'hashed_password_123');
```

### INSERT banyak data sekaligus

```sql
INSERT INTO users (username, email, password) VALUES
('user1', 'user1@email.com', 'pass1'),
('user2', 'user2@email.com', 'pass2'),
('user3', 'user3@email.com', 'pass3');
```

### SELECT

```sql
SELECT * FROM users;
SELECT id, username, email FROM users;
SELECT * FROM users WHERE username = 'yusuf';
SELECT * FROM users WHERE is_active = TRUE ORDER BY created_at DESC;
SELECT * FROM users LIMIT 10 OFFSET 0;
```

### Hitung jumlah baris

```sql
SELECT COUNT(*) FROM users;
SELECT COUNT(*) FROM users WHERE is_active = TRUE;
```

### UPDATE

```sql
UPDATE users SET email = 'yusuf_baru@email.com' WHERE username = 'yusuf';
UPDATE users SET is_active = FALSE WHERE id = 5;
```

### DELETE

```sql
DELETE FROM users WHERE id = 5;
DELETE FROM users WHERE is_active = FALSE;
```

---

## 7. Hak Akses / Privileges

### Beri akses database ke user

```sql
GRANT ALL PRIVILEGES ON DATABASE nama_database TO nama_user;
```

### Beri akses tabel ke user

```sql
GRANT SELECT, INSERT, UPDATE, DELETE ON nama_tabel TO nama_user;
```

### Beri akses semua tabel di schema public

```sql
GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO nama_user;
```

### Beri akses sequence (untuk SERIAL / auto-increment)

```sql
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO nama_user;
```

### Cabut hak akses

```sql
REVOKE ALL PRIVILEGES ON DATABASE nama_database FROM nama_user;
REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM nama_user;
```

### Set default privileges (untuk tabel yang dibuat di masa depan)

```sql
ALTER DEFAULT PRIVILEGES IN SCHEMA public
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO nama_user;

ALTER DEFAULT PRIVILEGES IN SCHEMA public
GRANT USAGE, SELECT ON SEQUENCES TO nama_user;
```

---

## 8. Backup & Restore

### Backup satu database

```bash
pg_dump -U postgres -d nama_database -F c -f backup.dump
```

### Backup dalam format SQL

```bash
pg_dump -U postgres -d nama_database > backup.sql
```

### Backup semua database

```bash
pg_dumpall -U postgres > all_databases.sql
```

### Backup tabel tertentu

```bash
pg_dump -U postgres -d nama_database -t nama_tabel > tabel_backup.sql
```

### Restore dari file .dump

```bash
pg_restore -U postgres -d nama_database -F c backup.dump
```

### Restore dari file .sql

```bash
psql -U postgres -d nama_database < backup.sql
```

### Restore semua database

```bash
psql -U postgres < all_databases.sql
```

### Backup otomatis dengan cron (setiap hari jam 2 pagi)

```bash
crontab -e
```

Tambahkan:

```
0 2 * * * pg_dump -U postgres -d nama_database -F c -f /backup/db_$(date +\%Y\%m\%d).dump
```

---

## 9. Monitoring & Info Sistem

### Cek koneksi aktif

```sql
SELECT pid, usename, datname, client_addr, state, query, query_start
FROM pg_stat_activity
ORDER BY query_start DESC;
```

### Cek jumlah koneksi per user

```sql
SELECT usename, COUNT(*) AS total_connections
FROM pg_stat_activity
GROUP BY usename
ORDER BY total_connections DESC;
```

### Cek jumlah koneksi per database

```sql
SELECT datname, COUNT(*) AS connections
FROM pg_stat_activity
GROUP BY datname
ORDER BY connections DESC;
```

### Kill koneksi tertentu

```sql
SELECT pg_terminate_backend(pid_yang_ingin_dimatikan);
```

### Kill semua koneksi ke database tertentu

```sql
SELECT pg_terminate_backend(pid)
FROM pg_stat_activity
WHERE datname = 'nama_database' AND pid <> pg_backend_pid();
```

### Cek versi PostgreSQL

```sql
SELECT version();
```

### Cek konfigurasi saat ini

```sql
SHOW ALL;
SHOW max_connections;
SHOW shared_buffers;
SHOW work_mem;
SHOW data_directory;
SHOW config_file;
SHOW hba_file;
```

### Cek uptime server

```sql
SELECT pg_postmaster_start_time();
SELECT now() - pg_postmaster_start_time() AS uptime;
```

### Cek query yang berjalan lambat

```sql
SELECT pid, now() - query_start AS duration, usename, query
FROM pg_stat_activity
WHERE state = 'active'
ORDER BY duration DESC;
```

### Cek tabel yang paling sering diakses

```sql
SELECT relname, seq_scan, seq_tup_read, idx_scan, idx_tup_fetch
FROM pg_stat_user_tables
ORDER BY seq_scan DESC;
```

### Cek index yang tidak terpakai

```sql
SELECT indexrelname, idx_scan
FROM pg_stat_user_indexes
WHERE idx_scan = 0
ORDER BY indexrelname;
```

---

## 10. Konfigurasi Penting

### File konfigurasi utama

```bash
# Lokasi file config (biasanya)
/etc/postgresql/<versi>/main/postgresql.conf
/etc/postgresql/<versi>/main/pg_hba.conf
```

### Cek lokasi dari psql

```sql
SHOW config_file;
SHOW hba_file;
```

### postgresql.conf - Setting penting

```ini
# Koneksi
listen_addresses = 'localhost'          # Ubah ke '*' untuk akses remote
port = 5432
max_connections = 100

# Memory
shared_buffers = 256MB                  # 25% dari RAM
work_mem = 4MB
maintenance_work_mem = 128MB

# Logging
log_statement = 'all'                   # none, ddl, mod, all
log_duration = on
log_min_duration_statement = 1000       # Log query > 1 detik (ms)

# Timezone
timezone = 'Asia/Jakarta'
```

### pg_hba.conf - Akses kontrol

```
# TYPE  DATABASE        USER            ADDRESS                 METHOD

# Local
local   all             all                                     peer
# IPv4 local
host    all             all             127.0.0.1/32            md5
# Akses dari network tertentu
host    all             all             192.168.1.0/24          md5
# Akses dari semua (HATI-HATI di production)
host    all             all             0.0.0.0/0               md5
```

### Reload config tanpa restart

```bash
sudo -u postgres psql -c "SELECT pg_reload_conf();"
```

Atau:

```bash
sudo systemctl reload postgresql
```

### Restart PostgreSQL (jika perlu)

```bash
sudo systemctl restart postgresql
```

---

## 11. Perintah psql yang Sering Dipakai

| Perintah | Fungsi |
|---|---|
| `\q` | Keluar dari psql |
| `\l` | List semua database |
| `\c nama_db` | Pindah ke database lain |
| `\dt` | List semua tabel |
| `\dt+` | List tabel dengan ukuran |
| `\d nama_tabel` | Lihat struktur tabel |
| `\d+ nama_tabel` | Lihat struktur tabel (detail) |
| `\du` | List semua user/role |
| `\dn` | List semua schema |
| `\di` | List semua index |
| `\dv` | List semua view |
| `\df` | List semua function |
| `\ds` | List semua sequence |
| `\x` | Toggle expanded display (format vertikal) |
| `\timing` | Toggle waktu eksekusi query |
| `\i file.sql` | Jalankan file SQL |
| `\o output.txt` | Redirect output ke file |
| `\e` | Edit query di text editor |
| `\h` | Help SQL commands |
| `\?` | Help psql commands |
| `\password nama_user` | Ganti password user |
| `\conninfo` | Info koneksi saat ini |

---

## 12. Troubleshooting

### Error: "peer authentication failed"

Ubah method di `pg_hba.conf` dari `peer` ke `md5`:

```bash
sudo nano /etc/postgresql/<versi>/main/pg_hba.conf
```

Ubah:
```
local   all   all   peer
```
Menjadi:
```
local   all   all   md5
```

Lalu reload:
```bash
sudo systemctl reload postgresql
```

### Error: "password authentication failed"

```bash
# Reset password user
sudo -u postgres psql
ALTER USER nama_user WITH PASSWORD 'password_baru';
\q
```

### Error: "FATAL: database does not exist"

```bash
# Cek database yang ada
sudo -u postgres psql -c "\l"

# Buat database jika belum ada
sudo -u postgres psql -c "CREATE DATABASE nama_database;"
```

### Error: "could not connect to server: Connection refused"

```bash
# Cek apakah PostgreSQL jalan
sudo systemctl status postgresql

# Start jika mati
sudo systemctl start postgresql

# Cek port
ss -tlnp | grep 5432
```

### Error: "too many connections"

```sql
-- Cek max_connections
SHOW max_connections;

-- Cek koneksi aktif
SELECT COUNT(*) FROM pg_stat_activity;

-- Kill koneksi idle
SELECT pg_terminate_backend(pid)
FROM pg_stat_activity
WHERE state = 'idle'
AND query_start < now() - interval '10 minutes';
```

### Tidak bisa akses remote

1. Edit `postgresql.conf`:
   ```
   listen_addresses = '*'
   ```

2. Edit `pg_hba.conf`, tambahkan:
   ```
   host    all    all    0.0.0.0/0    md5
   ```

3. Restart:
   ```bash
   sudo systemctl restart postgresql
   ```

4. Cek firewall:
   ```bash
   sudo ufw allow 5432/tcp
   ```

### Cek log error PostgreSQL

```bash
# Lokasi log (bervariasi)
sudo tail -f /var/log/postgresql/postgresql-<versi>-main.log
```

---

**Referensi**: [Dokumentasi Resmi PostgreSQL](https://www.postgresql.org/docs/)
