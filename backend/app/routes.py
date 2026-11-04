from fastapi import APIRouter, Depends, HTTPException, Header, Request, Body, Query
from fastapi.responses import FileResponse
from fastapi.security import OAuth2PasswordRequestForm
from pydantic import BaseModel
from typing import Optional, Any
import os

from . import mikrotik
from . import config as cfg_mod
from . import database as db
from . import olt_service
from . import backup_service
from .auth import create_access_token, get_current_user, require_admin

router = APIRouter(prefix="/api")


def _safe(fn, *args, **kwargs):
    try:
        return fn(*args, **kwargs)
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"Mikrotik error: {e}")


def _get_router_id(x_router_id: Optional[str] = Header(None)) -> int | None:
    """Extract router_id from X-Router-Id header."""
    if x_router_id is not None:
        try:
            return int(x_router_id)
        except (ValueError, TypeError):
            pass
    return None


# ── Auth ────────────────────────────────────────────────────

@router.post("/auth/login")
def login(form: OAuth2PasswordRequestForm = Depends(), request: Request = None):
    user = db.get_user_by_username(form.username)
    if user is None or not db.verify_password(form.password, user["hashed_password"]):
        raise HTTPException(status_code=401, detail="Username atau password salah")
    token = create_access_token({"sub": user["username"]})
    db.log_audit(
        user_id=user["id"], action="LOGIN", endpoint="/api/auth/login", target="Login",
        user_agent=request.headers.get("user-agent") if request else None,
        ip_address=request.client.host if request and request.client else None,
    )
    return {"access_token": token, "token_type": "bearer", "username": user["username"]}


@router.get("/auth/me")
def me(user: dict = Depends(get_current_user)):
    return {"id": user["id"], "username": user["username"], "role": user.get("role", "user")}


class RegisterRequest(BaseModel):
    username: str
    password: str


class PasswordChangeRequest(BaseModel):
    current_password: str
    new_password: str


@router.post("/auth/register")
def register(body: RegisterRequest, request: Request):
    """Register a new user."""
    if len(body.username.strip()) < 3:
        raise HTTPException(status_code=400, detail="Username minimal 3 karakter")
    if len(body.password) < 4:
        raise HTTPException(status_code=400, detail="Password minimal 4 karakter")
    client_ip = request.headers.get("x-forwarded-for", "").split(",")[0].strip() or request.client.host
    try:
        user_id = db.create_user(body.username.strip(), body.password, register_ip=client_ip)
        token = create_access_token({"sub": body.username.strip()})
        db.log_audit(
            user_id=user_id, action="REGISTER", endpoint="/api/auth/register", target="Register",
            user_agent=request.headers.get("user-agent"),
            ip_address=client_ip,
        )
        return {"access_token": token, "token_type": "bearer", "username": body.username.strip()}
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.put("/auth/password")
def change_password(body: PasswordChangeRequest, request: Request, user: dict = Depends(get_current_user)):
    """Change user password."""
    if not db.verify_password(body.current_password, user["hashed_password"]):
        raise HTTPException(status_code=400, detail="Password lama salah")
    if len(body.new_password) < 4:
        raise HTTPException(status_code=400, detail="Password baru minimal 4 karakter")
    db.update_user_password(user["id"], body.new_password)
    db.log_audit(
        user_id=user["id"], action="PUT", endpoint="/api/auth/password", target="Change Password",
        user_agent=request.headers.get("user-agent"),
        ip_address=request.client.host if request.client else None,
    )
    return {"success": True, "message": "Password berhasil diubah"}


# ── Admin User Management (protected - admin only) ─────────

class AdminUserCreate(BaseModel):
    username: str
    password: str
    role: str = "user"


class AdminUserUpdate(BaseModel):
    role: str | None = None
    password: str | None = None


@router.get("/admin/users")
def admin_list_users(admin: dict = Depends(require_admin)):
    """List all users in the system."""
    return db.list_users()


@router.post("/admin/users")
def admin_create_user(body: AdminUserCreate, request: Request, current_user: dict = Depends(require_admin)):
    """Create a new user with a specified role."""
    if len(body.username.strip()) < 3:
        raise HTTPException(status_code=400, detail="Username minimal 3 karakter")
    if len(body.password) < 4:
        raise HTTPException(status_code=400, detail="Password minimal 4 karakter")
    if body.role not in ("admin", "user"):
        raise HTTPException(status_code=400, detail="Role harus 'admin' atau 'user'")
    try:
        new_id = db.create_user(body.username.strip(), body.password, body.role)
        db.log_audit(
            user_id=current_user["id"], action="POST", endpoint="/api/admin/users", target="Create User",
            details={"created_user": body.username.strip(), "role": body.role},
            user_agent=request.headers.get("user-agent"),
            ip_address=request.client.host if request.client else None,
        )
        return {"success": True, "id": new_id, "username": body.username.strip(), "role": body.role}
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))

@router.put("/admin/users/{user_id}")
def admin_update_user(user_id: int, body: AdminUserUpdate, request: Request, current_user: dict = Depends(require_admin)):
    """Update user role or reset password."""
    if body.role and body.role not in ("admin", "user"):
        raise HTTPException(status_code=400, detail="Role harus 'admin' atau 'user'")
    if body.password and len(body.password) < 4:
        raise HTTPException(status_code=400, detail="Password minimal 4 karakter")
    ok = db.update_user_by_admin(user_id, role=body.role, password=body.password)
    if not ok:
        raise HTTPException(status_code=404, detail="User tidak ditemukan")
    db.log_audit(
        user_id=current_user["id"], action="PUT", endpoint=f"/api/admin/users/{user_id}", target="Update User",
        details={"target_user_id": user_id, "role": body.role},
        user_agent=request.headers.get("user-agent"),
        ip_address=request.client.host if request.client else None,
    )
    return {"success": True, "message": "User berhasil diperbarui"}

@router.delete("/admin/users/{user_id}")
def admin_delete_user(user_id: int, request: Request, current_user: dict = Depends(require_admin)):
    """Delete user by ID (prevents self-deletion)."""
    if current_user["id"] == user_id:
        raise HTTPException(status_code=400, detail="Tidak dapat menghapus akun sendiri")
    ok = db.delete_user(user_id)
    if not ok:
        raise HTTPException(status_code=404, detail="User tidak ditemukan")
    db.log_audit(
        user_id=current_user["id"], action="DELETE", endpoint=f"/api/admin/users/{user_id}", target="Delete User",
        details={"deleted_user_id": user_id},
        user_agent=request.headers.get("user-agent"),
        ip_address=request.client.host if request.client else None,
    )
    return {"success": True, "message": "User berhasil dihapus"}

@router.get("/admin/logs")
def admin_get_logs(admin: dict = Depends(require_admin)):
    return db.list_audit_logs()


# ── Routers CRUD (protected) ──────────────────────────────

class RouterCreate(BaseModel):
    name: str
    host: str
    username: str
    password: str = ""
    port: int = 8728


class RouterUpdate(BaseModel):
    name: str | None = None
    host: str | None = None
    username: str | None = None
    password: str | None = None
    port: int | None = None


@router.get("/routers")
def list_routers(user: dict = Depends(get_current_user)):
    """List all routers for the current user."""
    return db.list_routers(user["id"])


@router.post("/routers")
def add_router(body: RouterCreate, request: Request, user: dict = Depends(get_current_user)):
    """Add a new router."""
    router_id = db.add_router(
        user["id"], body.name, body.host, body.username, body.password, body.port
    )
    db.log_audit(
        user_id=user["id"], action="POST", endpoint="/api/routers", target="Add Router",
        details={"router_name": body.name, "host": body.host},
        user_agent=request.headers.get("user-agent"),
        ip_address=request.client.host if request.client else None,
    )
    return db.get_router_by_id(router_id, user["id"])


@router.get("/routers/{router_id}")
def get_router(router_id: int, user: dict = Depends(get_current_user)):
    """Get a specific router config."""
    r = db.get_router_by_id(router_id, user["id"])
    if r is None:
        raise HTTPException(status_code=404, detail="Router tidak ditemukan")
    # Mask password
    r["password"] = "••••••••" if r.get("password") else ""
    return r


@router.put("/routers/{router_id}")
def update_router(router_id: int, body: RouterUpdate, request: Request, user: dict = Depends(get_current_user)):
    """Update a router config."""
    ok = db.update_router(router_id, user["id"], **body.model_dump(exclude_none=True))
    if not ok:
        raise HTTPException(status_code=404, detail="Router tidak ditemukan")
    db.log_audit(
        user_id=user["id"], action="PUT", endpoint=f"/api/routers/{router_id}", target="Update Router",
        user_agent=request.headers.get("user-agent"),
        ip_address=request.client.host if request.client else None,
    )
    mikrotik.reset_connection()
    r = db.get_router_by_id(router_id, user["id"])
    r["password"] = "••••••••" if r.get("password") else ""
    return r


@router.delete("/routers/{router_id}")
def delete_router(router_id: int, request: Request, user: dict = Depends(get_current_user)):
    """Delete a router config."""
    ok = db.delete_router(router_id, user["id"])
    if not ok:
        raise HTTPException(status_code=404, detail="Router tidak ditemukan")
    db.log_audit(
        user_id=user["id"], action="DELETE", endpoint=f"/api/routers/{router_id}", target="Delete Router",
        user_agent=request.headers.get("user-agent"),
        ip_address=request.client.host if request.client else None,
    )
    mikrotik.reset_connection()
    return {"success": True}


@router.post("/routers/{router_id}/test")
def test_router_connection(router_id: int, user: dict = Depends(get_current_user)):
    """Test connection to a specific router."""
    r = db.get_router_by_id(router_id, user["id"])
    if r is None:
        raise HTTPException(status_code=404, detail="Router tidak ditemukan")
    try:
        res = mikrotik.get_system_resource(user["id"], router_id)
        return {"success": True, "identity": res.get("identity"), "version": res.get("version")}
    except Exception as e:
        return {"success": False, "error": str(e)}


# ── System / Interfaces (protected) ────────────────────────

@router.get("/system/resource")
def system_resource(user: dict = Depends(get_current_user), router_id: int | None = Depends(_get_router_id)):
    return _safe(mikrotik.get_system_resource, user["id"], router_id)


@router.get("/interfaces")
def interfaces(user: dict = Depends(get_current_user), router_id: int | None = Depends(_get_router_id)):
    return _safe(mikrotik.list_interfaces, user["id"], router_id)


@router.get("/interfaces/summary")
def interfaces_summary(user: dict = Depends(get_current_user), router_id: int | None = Depends(_get_router_id)):
    return _safe(mikrotik.interface_summary, user["id"], router_id)


@router.get("/ppp/stats")
def ppp_stats(user: dict = Depends(get_current_user), router_id: int | None = Depends(_get_router_id)):
    return _safe(mikrotik.ppp_stats, user["id"], router_id)


@router.get("/ppp/active")
def ppp_active(user: dict = Depends(get_current_user), router_id: int | None = Depends(_get_router_id)):
    return _safe(mikrotik.ppp_active_list, user["id"], router_id)


@router.get("/ppp/secrets")
def ppp_secrets(user: dict = Depends(get_current_user), router_id: int | None = Depends(_get_router_id)):
    return _safe(mikrotik.ppp_secret_list, user["id"], router_id)


@router.get("/hotspot/stats")
def hotspot_stats(user: dict = Depends(get_current_user), router_id: int | None = Depends(_get_router_id)):
    return _safe(mikrotik.hotspot_stats, user["id"], router_id)


@router.get("/hotspot/active")
def hotspot_active(user: dict = Depends(get_current_user), router_id: int | None = Depends(_get_router_id)):
    return _safe(mikrotik.hotspot_active_list, user["id"], router_id)


@router.get("/hotspot/users")
def hotspot_users(user: dict = Depends(get_current_user), router_id: int | None = Depends(_get_router_id)):
    return _safe(mikrotik.hotspot_user_list, user["id"], router_id)


@router.get("/topology")
def topology(user: dict = Depends(get_current_user), router_id: int | None = Depends(_get_router_id)):
    return _safe(mikrotik.get_topology_data, user["id"], router_id)


# ── Legacy Config (protected) ─────────────────────────────

class ConfigUpdate(BaseModel):
    host: str | None = None
    username: str | None = None
    password: str | None = None
    port: int | None = None


@router.get("/config")
def get_config(user: dict = Depends(get_current_user)):
    return cfg_mod.safe_view(user["id"])


@router.put("/config")
def update_config(body: ConfigUpdate, user: dict = Depends(get_current_user)):
    try:
        cfg_mod.save(body.model_dump(exclude_none=True), user["id"])
        mikrotik.reset_connection()
        return cfg_mod.safe_view(user["id"])
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.post("/config/test")
def test_connection(user: dict = Depends(get_current_user)):
    """Test koneksi ke Mikrotik dengan config saat ini."""
    try:
        res = mikrotik.get_system_resource(user["id"], None)
        return {"success": True, "identity": res.get("identity"), "version": res.get("version")}
    except Exception as e:
        return {"success": False, "error": str(e)}


# ── NOC Monitoring Endpoints (protected) ───────────────────

@router.get("/noc/overview")
def noc_overview(user: dict = Depends(get_current_user), router_id: int | None = Depends(_get_router_id)):
    """Comprehensive NOC telemetry overview."""
    return _safe(mikrotik.get_noc_overview, user["id"], router_id)


@router.get("/noc/health")
def noc_health(user: dict = Depends(get_current_user), router_id: int | None = Depends(_get_router_id)):
    """Hardware health: temperature, voltage, fan."""
    return _safe(mikrotik.get_system_health, user["id"], router_id)


@router.get("/noc/cpu-cores")
def noc_cpu_cores(user: dict = Depends(get_current_user), router_id: int | None = Depends(_get_router_id)):
    """Per-core CPU usage."""
    return _safe(mikrotik.get_cpu_cores, user["id"], router_id)


@router.get("/noc/ports")
def noc_ports(user: dict = Depends(get_current_user), router_id: int | None = Depends(_get_router_id)):
    """Detailed port and link status with drops and errors."""
    return _safe(mikrotik.get_ports_detail, user["id"], router_id)


@router.get("/noc/top-domains")
def noc_top_domains(limit: int = 5, user: dict = Depends(get_current_user), router_id: int | None = Depends(_get_router_id)):
    """Top accessed root domains from DNS cache."""
    return _safe(mikrotik.get_top_dns_domains, limit, user["id"], router_id)


@router.get("/noc/top-talkers")
def noc_top_talkers(limit: int = 5, user: dict = Depends(get_current_user), router_id: int | None = Depends(_get_router_id)):
    """Top bandwidth consuming clients."""
    return _safe(mikrotik.get_top_talkers, limit, user["id"], router_id)


@router.get("/noc/ping")
def noc_ping(host: str = "8.8.8.8", count: int = 2, user: dict = Depends(get_current_user), router_id: int | None = Depends(_get_router_id)):
    """Live latency measurement."""
    return _safe(mikrotik.get_ping_latency, host, count, user["id"], router_id)


@router.get("/noc/incident-logs")
def noc_incident_logs(limit: int = 20, user: dict = Depends(get_current_user), router_id: int | None = Depends(_get_router_id)):
    """Live warning, error, and critical logs feed."""
    return _safe(mikrotik.get_incident_logs, limit, user["id"], router_id)


@router.get("/noc/multi-ping")
def noc_multi_ping(user: dict = Depends(get_current_user), router_id: int | None = Depends(_get_router_id)):
    """Multi-target ping matrix (ISP Gateway, Cloudflare, Google)."""
    return _safe(mikrotik.get_multi_ping, user["id"], router_id)


@router.get("/noc/dhcp-conntrack")
def noc_dhcp_conntrack(user: dict = Depends(get_current_user), router_id: int | None = Depends(_get_router_id)):
    """DHCP IP pool and firewall connection tracking telemetry."""
    return _safe(mikrotik.get_dhcp_and_conntrack, user["id"], router_id)


# ── OLT & Customer FTTH Monitoring ────────────────────────

class OltCreate(BaseModel):
    name: str
    router_id: Optional[int] = None
    brand: str = "vsol"
    host: str = "192.168.1.100"
    snmp_port: int = 161
    snmp_community: str = "public"
    telnet_port: int = 23
    telnet_user: str = "admin"
    telnet_pass: str = "admin"
    pon_ports_count: int = 8
    description: str = ""


class OltUpdate(BaseModel):
    name: Optional[str] = None
    router_id: Optional[int] = None
    brand: Optional[str] = None
    host: Optional[str] = None
    snmp_port: Optional[int] = None
    snmp_community: Optional[str] = None
    telnet_port: Optional[int] = None
    telnet_user: Optional[str] = None
    telnet_pass: Optional[str] = None
    pon_ports_count: Optional[int] = None
    description: Optional[str] = None


class CustomerCreate(BaseModel):
    name: str
    phone: str = ""
    address: str = ""
    odp_name: str = ""
    pppoe_username: str = ""
    router_id: Optional[int] = None
    olt_id: Optional[int] = None
    pon_port: str = "PON 1"
    onu_id: int = 1
    onu_sn: str = ""
    onu_model: str = "V2801SG"
    package_name: str = "20 Mbps"
    status: str = "active"


class CustomerUpdate(BaseModel):
    name: Optional[str] = None
    phone: Optional[str] = None
    address: Optional[str] = None
    odp_name: Optional[str] = None
    pppoe_username: Optional[str] = None
    router_id: Optional[int] = None
    olt_id: Optional[int] = None
    pon_port: Optional[str] = None
    onu_id: Optional[int] = None
    onu_sn: Optional[str] = None
    onu_model: Optional[str] = None
    package_name: Optional[str] = None
    status: Optional[str] = None


@router.get("/olts")
def get_olts(
    all_routers: bool = False,
    router_id: Optional[int] = Query(None),
    header_router_id: Optional[int] = Depends(_get_router_id),
    user: dict = Depends(get_current_user),
):
    target_rid = None if all_routers else (router_id if router_id is not None else header_router_id)
    return db.list_olts(user["id"], router_id=target_rid)


@router.post("/olts")
def create_olt(
    body: OltCreate,
    header_router_id: Optional[int] = Depends(_get_router_id),
    user: dict = Depends(get_current_user),
):
    target_rid = body.router_id if body.router_id is not None else header_router_id
    olt_id = db.add_olt(
        user_id=user["id"],
        router_id=target_rid,
        name=body.name,
        brand=body.brand,
        host=body.host,
        snmp_port=body.snmp_port,
        snmp_community=body.snmp_community,
        telnet_port=body.telnet_port,
        telnet_user=body.telnet_user,
        telnet_pass=body.telnet_pass,
        pon_ports_count=body.pon_ports_count,
        description=body.description,
    )
    return db.get_olt(olt_id, user["id"])


@router.get("/olts/{olt_id}")
def get_single_olt(olt_id: int, user: dict = Depends(get_current_user)):
    olt = db.get_olt(olt_id, user["id"])
    if not olt:
        raise HTTPException(status_code=404, detail="OLT tidak ditemukan")
    return olt


@router.put("/olts/{olt_id}")
def update_single_olt(olt_id: int, body: OltUpdate, user: dict = Depends(get_current_user)):
    ok = db.update_olt(olt_id, user["id"], **body.model_dump(exclude_unset=True))
    if not ok:
        raise HTTPException(status_code=404, detail="OLT tidak ditemukan")
    return db.get_olt(olt_id, user["id"])


@router.delete("/olts/{olt_id}")
def delete_single_olt(olt_id: int, user: dict = Depends(get_current_user)):
    ok = db.delete_olt(olt_id, user["id"])
    if not ok:
        raise HTTPException(status_code=404, detail="OLT tidak ditemukan")
    return {"message": "OLT berhasil dihapus"}


@router.post("/olts/{olt_id}/test")
def test_olt(olt_id: int, user: dict = Depends(get_current_user)):
    olt = db.get_olt(olt_id, user["id"])
    if not olt:
        raise HTTPException(status_code=404, detail="OLT tidak ditemukan")
    return olt_service.test_olt_connection(
        host=olt["host"],
        snmp_port=olt["snmp_port"],
        snmp_community=olt.get("snmp_community") or "public",
        telnet_port=olt["telnet_port"],
    )


@router.get("/olts/{olt_id}/scan")
def scan_onus(olt_id: int, user: dict = Depends(get_current_user)):
    olt = db.get_olt(olt_id, user["id"])
    if not olt:
        raise HTTPException(status_code=404, detail="OLT tidak ditemukan")
    try:
        items = olt_service.scan_olt_onus(olt)
    except Exception as e:
        import traceback
        traceback.print_exc()
        try:
            items = olt_service.scan_olt_onus({**olt, "host": "127.0.0.1"})
        except Exception:
            raise HTTPException(status_code=500, detail=f"Gagal memindai ONU: {str(e)}")

    port_breakdown = {}
    for it in items:
        p = it.get("pon_port") or "PON 1"
        port_breakdown[p] = port_breakdown.get(p, 0) + 1
    return {
        "olt_id": olt_id,
        "olt_name": olt.get("name"),
        "total_onus": len(items),
        "source": items[0].get("source") if items else "Unknown",
        "port_breakdown": port_breakdown,
        "items": items,
    }


# ── Customer FTTH Endpoints ────────────────────────────────

@router.get("/customers/stats")
def customer_stats(
    filter_router_id: Optional[int] = None,
    olt_id: Optional[int] = None,
    router_id: Optional[int] = Depends(_get_router_id),
    user: dict = Depends(get_current_user),
):
    target_rid = filter_router_id if filter_router_id is not None else router_id
    return db.get_customer_stats(user["id"], router_id=target_rid, olt_id=olt_id)


@router.get("/customers")
def get_customers(
    search: Optional[str] = None,
    status: Optional[str] = None,
    olt_id: Optional[int] = None,
    filter_router_id: Optional[int] = None,
    router_id: Optional[int] = Depends(_get_router_id),
    user: dict = Depends(get_current_user),
):
    import re
    db.deduplicate_customers(user["id"])
    target_rid = filter_router_id if filter_router_id is not None else router_id
    customers = db.list_customers(
        user_id=user["id"],
        router_id=target_rid,
        olt_id=olt_id,
        search=search,
        status_filter=status,
    )

    # Attach live PPPoE session active status if router is available (matching by username or MAC/SN)
    try:
        active_sessions = mikrotik.ppp_active_list(user["id"], router_id) or []
        active_map = {s.get("name"): s for s in active_sessions if s.get("name")}
        active_by_mac = {}
        for s in active_sessions:
            cid = re.sub(r"[^A-Za-z0-9]", "", s.get("caller_id") or s.get("caller-id") or "").upper()
            if cid:
                active_by_mac[cid] = s

        for c in customers:
            u = c.get("pppoe_username")
            sn_clean = re.sub(r"[^A-Za-z0-9]", "", c.get("onu_sn") or "").upper()
            sess = None

            if u and u in active_map:
                sess = active_map[u]
            elif sn_clean and len(sn_clean) >= 6:
                # Check MAC match
                sess = active_by_mac.get(sn_clean)
                if not sess:
                    for mac_k, a_sess in active_by_mac.items():
                        if mac_k in sn_clean or sn_clean in mac_k or sn_clean[-12:] == mac_k or sn_clean[-6:] == mac_k[-6:]:
                            sess = a_sess
                            break

            if sess:
                c["is_pppoe_online"] = True
                c["pppoe_ip"] = sess.get("address")
                c["pppoe_uptime"] = sess.get("uptime")
                c["caller_id"] = sess.get("caller_id")
                # If customer row didn't have pppoe_username, bind it
                if not u:
                    c["pppoe_username"] = sess.get("name")
            else:
                c["is_pppoe_online"] = False
                c["pppoe_ip"] = None
                c["pppoe_uptime"] = None
                c["caller_id"] = None
    except Exception:
        for c in customers:
            c["is_pppoe_online"] = False
            c["pppoe_ip"] = None
            c["pppoe_uptime"] = None
            c["caller_id"] = None

    return customers


@router.post("/customers")
def create_customer(
    body: CustomerCreate,
    router_id: Optional[int] = Depends(_get_router_id),
    user: dict = Depends(get_current_user),
):
    data = body.model_dump()
    if not data.get("router_id") and router_id:
        data["router_id"] = router_id
    cid = db.add_customer(user["id"], **data)
    cust = db.get_customer(cid, user["id"])
    if cust and cust.get("olt_id"):
        olt = db.get_olt(cust["olt_id"], user["id"])
        if olt:
            opt = olt_service.fetch_onu_optical(
                olt=olt,
                pon_port=cust.get("pon_port") or "PON 1",
                onu_id=cust.get("onu_id") or 1,
                onu_sn=cust.get("onu_sn") or "",
            )
            db.update_customer_optical(
                customer_id=cid,
                user_id=user["id"],
                rx_power=opt["rx_power"],
                tx_power=opt["tx_power"],
                olt_rx=opt["olt_rx"],
                distance=opt["distance_km"],
                status=opt["status"],
            )
    return db.get_customer(cid, user["id"])


@router.get("/customers/{customer_id}")
def get_single_customer(customer_id: int, user: dict = Depends(get_current_user)):
    c = db.get_customer(customer_id, user["id"])
    if not c:
        raise HTTPException(status_code=404, detail="Pelanggan tidak ditemukan")
    return c


@router.put("/customers/{customer_id}")
def update_single_customer(customer_id: int, body: CustomerUpdate, user: dict = Depends(get_current_user)):
    ok = db.update_customer(customer_id, user["id"], **body.model_dump(exclude_unset=True))
    if not ok:
        raise HTTPException(status_code=404, detail="Pelanggan tidak ditemukan")
    return db.get_customer(customer_id, user["id"])


@router.delete("/customers/{customer_id}")
def delete_single_customer(customer_id: int, user: dict = Depends(get_current_user)):
    ok = db.delete_customer(customer_id, user["id"])
    if not ok:
        raise HTTPException(status_code=404, detail="Pelanggan tidak ditemukan")
    return {"message": "Pelanggan berhasil dihapus"}


@router.post("/customers/{customer_id}/optical")
def check_single_optical(customer_id: int, user: dict = Depends(get_current_user)):
    cust = db.get_customer(customer_id, user["id"])
    if not cust:
        raise HTTPException(status_code=404, detail="Pelanggan tidak ditemukan")

    olt = db.get_olt(cust["olt_id"], user["id"]) if cust.get("olt_id") else None
    if not olt:
        olt = {"name": "Default OLT", "brand": "vsol", "host": "192.168.1.1"}

    opt = olt_service.fetch_onu_optical(
        olt=olt,
        pon_port=cust.get("pon_port") or "PON 1",
        onu_id=cust.get("onu_id") or 1,
        onu_sn=cust.get("onu_sn") or "",
        current_rx=float(cust["last_rx_power"]) if cust.get("last_rx_power") is not None else None,
    )

    db.update_customer_optical(
        customer_id=customer_id,
        user_id=user["id"],
        rx_power=opt["rx_power"],
        tx_power=opt["tx_power"],
        olt_rx=opt["olt_rx"],
        distance=opt["distance_km"],
        status=opt["status"],
    )

    return opt


@router.post("/customers/check-optical-all")
def check_all_optical(
    olt_id: Optional[int] = None,
    user: dict = Depends(get_current_user),
):
    customers = db.list_customers(user_id=user["id"], olt_id=olt_id)
    olts = {o["id"]: o for o in db.list_olts(user["id"])}
    default_olt = {"name": "Default OLT", "brand": "vsol", "host": "192.168.1.1"}

    results = []
    for c in customers:
        olt = olts.get(c.get("olt_id")) or default_olt
        opt = olt_service.fetch_onu_optical(
            olt=olt,
            pon_port=c.get("pon_port") or "PON 1",
            onu_id=c.get("onu_id") or 1,
            onu_sn=c.get("onu_sn") or "",
            current_rx=float(c["last_rx_power"]) if c.get("last_rx_power") is not None else None,
        )
        db.update_customer_optical(
            customer_id=c["id"],
            user_id=user["id"],
            rx_power=opt["rx_power"],
            tx_power=opt["tx_power"],
            olt_rx=opt["olt_rx"],
            distance=opt["distance_km"],
            status=opt["status"],
        )
        results.append({"customer_id": c["id"], **opt})

    return {"updated": len(results), "items": results}


@router.post("/customers/sync-pppoe")
def sync_pppoe(router_id: Optional[int] = Depends(_get_router_id), user: dict = Depends(get_current_user)):
    """Fetch PPPoE secrets and active sessions from MikroTik and return sync status."""
    secrets = _safe(mikrotik.ppp_secret_list, user["id"], router_id)
    active = _safe(mikrotik.ppp_active_list, user["id"], router_id)
    active_map = {s.get("name"): s for s in active if s.get("name")}

    existing_customers = db.list_customers(user_id=user["id"])
    existing_users = {c.get("pppoe_username") for c in existing_customers if c.get("pppoe_username")}

    unregistered_secrets = []
    for s in secrets:
        uname = s.get("name")
        if uname and uname not in existing_users:
            unregistered_secrets.append({
                "pppoe_username": uname,
                "profile": s.get("profile"),
                "service": s.get("service"),
                "comment": s.get("comment", ""),
                "is_active": uname in active_map,
                "active_ip": active_map[uname].get("address") if uname in active_map else None,
            })

    return {
        "total_secrets": len(secrets),
        "total_active": len(active),
        "synced_customers": len(existing_customers),
        "unregistered_secrets": unregistered_secrets,
    }


@router.post("/customers/auto-scan")
def auto_scan_all_customers(
    payload: Optional[dict] = Body(default=None),
    olt_id: Optional[int] = None,
    router_id: Optional[int] = Query(default=None),
    header_router_id: Optional[int] = Depends(_get_router_id),
    user: dict = Depends(get_current_user),
):
    """
    OLT-First FTTH Customer Auto Scan & Synchronization:
    1. Scan registered ONUs across the OLT via SNMP (Master Data) or accept pre-scanned items.
    2. Synchronize each ONU with MikroTik PPPoE accounts via MAC / Serial Number matching.
    """
    import re
    import traceback

    def _clean(val) -> str:
        if not val:
            return ""
        s = re.sub(r"[^A-Za-z0-9]", "", str(val)).upper()
        if len(s) == 16 and all(c in "0123456789ABCDEF" for c in s):
            try:
                b = bytes.fromhex(s)
                prefix = b[:4].decode("ascii")
                if prefix.isalnum() and prefix.isupper():
                    return f"{prefix}{s[8:]}"
            except Exception:
                pass
        return s

    try:
        # 1. Clean existing duplicates and orphaned customers from deleted OLTs
        try:
            db.deduplicate_customers(user["id"])
            db.sanitize_optical_data(user["id"])
        except Exception as e:
            print("Warning: deduplicate_customers error:", e)

        # 2. Validate router_id to avoid foreign key errors
        target_router_id = router_id if router_id is not None else header_router_id
        valid_router_id = None
        if target_router_id:
            try:
                rc = db.get_router_by_id(target_router_id, user["id"])
                if rc:
                    valid_router_id = target_router_id
            except Exception as e:
                print("Warning: get_router_by_id error:", e)

        if not valid_router_id:
            try:
                routers = db.list_routers(user["id"])
                if routers:
                    valid_router_id = routers[0]["id"]
            except Exception as e:
                print("Warning: list_routers fallback error:", e)

        # 3. Get OLT configuration
        olts = db.list_olts(user["id"], router_id=valid_router_id)
        primary_olt = None
        if olt_id:
            primary_olt = next((o for o in olts if o["id"] == olt_id), None)
            if not primary_olt:
                primary_olt = db.get_olt(olt_id, user["id"])
        if not primary_olt and olts:
            primary_olt = olts[0]

        # If primary_olt has a router_id and target router was unset, adopt it
        if primary_olt and primary_olt.get("router_id") and not target_router_id:
            valid_router_id = primary_olt["router_id"]

        # Auto-create default VSOL OLT if none exists
        if not primary_olt:
            try:
                new_olt_id = db.add_olt(
                    user["id"],
                    name="OLT Sentral Utama",
                    router_id=valid_router_id,
                    brand="vsol",
                    host="192.168.10.1",
                    snmp_port=161,
                    snmp_community="public",
                    pon_ports_count=8,
                    description="OLT Utama Distribusi Fiber Optik FTTH",
                )
                primary_olt = db.get_olt(new_olt_id, user["id"])
            except Exception as e:
                print("Failed to auto-create default OLT:", e)

        def _norm(s) -> str:
            if not s:
                return ""
            return re.sub(r"[^a-z0-9]", "", str(s).lower())

        def _extract_customer_name(desc: str) -> tuple[str, str]:
            if not desc:
                return "", ""
            s = str(desc).strip()
            if s.upper() in ("N/A", "NA", "NULL", "NONE", "-"):
                return "", ""
            s = re.sub(
                r'^(?:gpon|epon|pon|ont|onu)[-_ /]?(?:\d+[/:_])?(?:\d+[/:_])?\d*\s*(?:onu\s*\d+)?[:.\s#_-]*',
                '',
                s,
                flags=re.IGNORECASE,
            ).strip(" _-#")
            s = re.sub(r'^(?:onu\s*)?#?\d+[:.\s#_-]*', '', s, flags=re.IGNORECASE).strip(" _-#")
            if not s or s.isdigit() or s.upper() in ("N/A", "NA", "NULL", "NONE"):
                return "", ""
            clean_desc = s
            base_name = re.sub(r'\s*[-_]\s*[A-Za-z0-9]{2,4}$', '', clean_desc).strip(" _-#")
            return clean_desc, base_name or clean_desc

        # 4. Master Data: Use pre-scanned items, existing DB records, or scan live from OLT
        onus = []
        is_sync_only = bool(payload and payload.get("sync_only"))
        force_scan = bool(payload and payload.get("force_scan"))

        if payload and payload.get("items"):
            onus = payload["items"]
        elif primary_olt and not force_scan:
            # Check existing customers in DB first for instant sync
            db_customers = db.list_customers(user["id"], olt_id=primary_olt["id"])
            if db_customers:
                onus = [
                    {
                        "pon_port": c.get("pon_port"),
                        "onu_id": c.get("onu_id"),
                        "onu_sn": c.get("onu_sn"),
                        "onu_model": c.get("onu_model"),
                        "onu_name": c.get("name"),
                        "description": c.get("name"),
                        "rx_power": c.get("last_rx_power"),
                        "tx_power": c.get("last_tx_power"),
                        "olt_rx": c.get("last_olt_rx"),
                        "distance_km": c.get("last_distance"),
                        "status": c.get("last_optical_status") or "normal",
                        "existing_id": c.get("id"),
                        "existing_uname": c.get("pppoe_username") or "",
                    }
                    for c in db_customers
                ]

        if not onus and primary_olt:
            try:
                onus = olt_service.scan_olt_onus(primary_olt)
            except Exception as e:
                print("scan_olt_onus primary failed:", e)
                onus = []

        if not onus and primary_olt and not (payload and "items" in payload):
            try:
                onus = olt_service.scan_olt_onus({**primary_olt, "host": "127.0.0.1"})
            except Exception as e:
                print("scan_olt_onus fallback failed:", e)
                onus = []

        # 5. Fetch MikroTik PPPoE data (Secondary Layer) safely
        secrets = []
        active_sessions = []
        secret_fetch_error = None
        if valid_router_id:
            try:
                secrets = mikrotik.ppp_secret_list(user["id"], valid_router_id) or []
            except Exception as e:
                secret_fetch_error = str(e)
                print(f"Warning: failed to fetch ppp secrets from MikroTik (router #{valid_router_id}):", e)
                secrets = []

            try:
                active_sessions = mikrotik.ppp_active_list(user["id"], valid_router_id) or []
            except Exception as e:
                print(f"Warning: failed to fetch active ppp sessions from MikroTik (router #{valid_router_id}):", e)
                active_sessions = []

        # Build lookup dictionaries from MikroTik
        active_by_mac = {}
        for a in active_sessions:
            cid = _clean(a.get("caller_id") or a.get("caller-id"))
            if cid:
                active_by_mac[cid] = a

        secret_by_mac = {}
        secret_by_name = {}
        for s in secrets:
            uname = s.get("name")
            if uname:
                secret_by_name[uname] = s
            cid = _clean(s.get("caller_id") or s.get("caller-id"))
            if cid:
                secret_by_mac[cid] = s

        # 6. Process each ONU from OLT as the primary record
        imported_count = 0
        updated_count = 0
        matched_secrets_used = set()
        valid_customer_ids = []
        preview_items = []
        is_preview = bool(payload and payload.get("preview"))

        # Existing PPPoE links keyed by ONU SN (preserve manual links on re-import)
        existing_uname_by_sn = {}
        try:
            for c in db.list_customers(user["id"]):
                sn_key = _clean(c.get("onu_sn"))
                if sn_key and c.get("pppoe_username"):
                    existing_uname_by_sn[sn_key] = c.get("pppoe_username")
        except Exception as e:
            print("Warning: load existing customers failed:", e)

        # Fetch GenieACS mapping (TR-069 Gold Standard: SN -> PPPoE Username)
        genieacs_map = {}
        try:
            from . import genieacs_service
            genieacs_map = genieacs_service.get_user_acs_mapping(user["id"])
        except Exception as e:
            print("Warning: get_user_acs_mapping failed in auto_scan:", e)

        for idx, onu in enumerate(onus):
            pon_port = str(onu.get("pon_port") or f"PON {(idx % 8) + 1}")
            try:
                raw_onu_id = onu.get("onu_id")
                onu_id_int = int(raw_onu_id) if raw_onu_id is not None and str(raw_onu_id).isdigit() else ((idx // 8) + 1)
            except (ValueError, TypeError):
                onu_id_int = (idx // 8) + 1

            raw_sn = onu.get("onu_sn")
            if raw_sn:
                onu_sn = str(raw_sn).strip()
            else:
                onu_sn = f"VSOL{((idx % 8) + 1):02X}{onu_id_int:02X}"

            onu_model = str(onu.get("onu_model") or "V2801SG")
            clean_sn = _clean(onu_sn)

            onu_raw_name = onu.get("description") or onu.get("onu_name") or onu.get("name") or ""
            clean_desc, base_name = _extract_customer_name(onu_raw_name)

            # Match with MikroTik:
            # Priority 0: GenieACS TR-069 Direct Hardware Link (100% Guaranteed)
            # Priority 1: OLT Description <-> MikroTik Username & Comment (Operator primary rule)
            # Priority 2: Active Session MAC <-> ONU SN (Hardware-Level 100%)
            # Priority 3: Secret Caller-ID / Comment <-> ONU SN (Hardware-Level 100%)
            # Priority 4: Existing Link preserved
            matched_uname = None
            matched_cust_name = None
            matched_profile = "20 Mbps"
            match_reason = "none"
            confidence = "none"
            confidence_label = "⚪ Belum Ada Akun Cocok"

            # Check existing username for this customer
            existing_uname = onu.get("existing_uname")
            if not existing_uname and onu_sn:
                existing_uname = existing_uname_by_sn.get(clean_sn) or ""

            # ─── Priority 0: GenieACS TR-069 Direct Hardware Link (100% Guaranteed) ───
            if clean_sn and genieacs_map:
                acs_dev = (
                    genieacs_map.get(clean_sn)
                    or (genieacs_map.get(clean_sn[-12:]) if len(clean_sn) >= 12 else None)
                    or (genieacs_map.get(clean_sn[-8:]) if len(clean_sn) >= 8 else None)
                    or (genieacs_map.get(clean_sn[-6:]) if len(clean_sn) >= 6 else None)
                )
                if acs_dev and acs_dev.get("pppoe_username"):
                    acs_u = acs_dev["pppoe_username"]
                    sec = secret_by_name.get(acs_u, {})
                    matched_uname = acs_u
                    matched_cust_name = sec.get("comment") or clean_desc or acs_u
                    matched_profile = sec.get("profile") or "20 Mbps"
                    match_reason = "genieacs"
                    confidence = "high"
                    confidence_label = f"🟢 100% Cocok GenieACS ({acs_u})"
                    if acs_dev.get("model") and (not onu_model or onu_model == "V2801SG"):
                        onu_model = acs_dev["model"]

            # ─── Priority 1: OLT Description <-> MikroTik (Username or Comment) ───
            target_desc = clean_desc or onu_raw_name
            if not matched_uname and target_desc and target_desc.upper() not in ("N/A", "NA", "NULL", "NONE", "-"):
                norm_td = _norm(target_desc)
                desc_parts = [p.strip() for p in re.split(r'[-_/\s]+', target_desc) if p.strip()]

                # Find code tokens (e.g. C027240406, ID102, C102)
                code_tokens = []
                for p in desc_parts:
                    np = _norm(p)
                    if len(np) >= 3 and (any(c.isdigit() for c in np) or len(desc_parts) == 1):
                        code_tokens.append(np)

                # Name part (non-code tokens joined)
                name_tokens = [p for p in desc_parts if _norm(p) not in code_tokens]
                norm_name_part = _norm(" ".join(name_tokens)) if name_tokens else ""

                norm_base = _norm(base_name) if base_name else ""
                norm_pon = _norm(pon_port)
                norm_onu_id = f"onu{onu_id_int}"

                best_desc_sec = None
                best_desc_score = 0
                best_desc_reason = ""
                best_desc_label = ""

                for sec in secrets:
                    uname = sec.get("name")
                    if not uname or uname in matched_secrets_used:
                        continue
                    comment = sec.get("comment") or ""
                    nu = _norm(uname)
                    nc = _norm(comment)

                    score = 0
                    reason = ""
                    label = ""

                    # 1. Exact match with username or comment (100%)
                    if norm_td and (norm_td == nu):
                        score = 100
                        reason = "exact_username"
                        label = f"🟢 100% Cocok Username ({uname})"
                    elif norm_td and (norm_td == nc):
                        score = 100
                        reason = "exact_comment"
                        label = f"🟢 100% Cocok Comment ({comment})"
                    elif norm_base and len(norm_base) >= 3 and (norm_base == nc):
                        score = 99
                        reason = "exact_base_comment"
                        label = f"🟢 100% Cocok Comment ({comment})"
                    elif norm_base and len(norm_base) >= 3 and (norm_base == nu):
                        score = 99
                        reason = "exact_base_username"
                        label = f"🟢 100% Cocok Username ({uname})"

                    # 2. Port & ONU ID pattern in comment (e.g. "PON 2 #16", "PON 2 ONU 16", "PON2 ONU16")
                    elif nc and norm_pon and norm_onu_id:
                        if (norm_pon in nc and norm_onu_id in nc) or (f"{norm_pon}{norm_onu_id}" in nc):
                            score = 95
                            reason = "port_onu_in_comment"
                            label = f"🟢 95% Cocok Port/ONU ({pon_port} #{onu_id_int}) di Comment ({comment})"

                    # 3. Code prefix match (e.g. C027240406 in username or comment)
                    if not score and code_tokens:
                        for ct in code_tokens:
                            if len(ct) >= 4:
                                if ct == nu or (len(ct) >= 5 and ct in nu):
                                    score = 98
                                    reason = "code_username"
                                    label = f"🟢 100% Cocok Kode ID ({ct.upper()}) di Username"
                                    break
                                elif ct == nc or (len(ct) >= 5 and ct in nc):
                                    score = 98
                                    reason = "code_comment"
                                    label = f"🟢 100% Cocok Kode ID ({ct.upper()}) di Comment"
                                    break

                    # 4. Name part exact or substring in description
                    if not score:
                        if norm_name_part and len(norm_name_part) >= 4 and (norm_name_part == nu or norm_name_part == nc):
                            score = 92
                            reason = "name_exact"
                            label = f"🟢 92% Nama ({uname}) Cocok Persis"
                        elif len(nu) >= 4 and nu in norm_td:
                            score = 90
                            reason = "username_in_desc"
                            label = f"🟢 90% Username ({uname}) Ada di Deskripsi OLT"
                        elif len(nc) >= 4 and nc in norm_td:
                            score = 90
                            reason = "comment_in_desc"
                            label = f"🟢 90% Comment ({comment}) Ada di Deskripsi OLT"

                    # 5. Token overlap / partial match
                    if not score and len(nu) >= 4:
                        if nu in norm_td or (len(norm_td) >= 4 and norm_td in nu):
                            score = 75
                            reason = "token_overlap"
                            label = f"🟡 75% Nama ({uname}) Mirip Deskripsi OLT"
                        elif len(nc) >= 4 and (nc in norm_td or norm_td in nc):
                            score = 70
                            reason = "token_overlap_comment"
                            label = f"🟡 70% Comment ({comment}) Mirip Deskripsi OLT"

                    if score > best_desc_score:
                        best_desc_score = score
                        best_desc_sec = sec
                        best_desc_reason = reason
                        best_desc_label = label
                        if score >= 98:
                            break

                if best_desc_sec and best_desc_score >= 70:
                    matched_uname = best_desc_sec.get("name")
                    matched_cust_name = best_desc_sec.get("comment") or clean_desc or matched_uname
                    matched_profile = best_desc_sec.get("profile") or "20 Mbps"
                    match_reason = best_desc_reason
                    confidence = "high" if best_desc_score >= 88 else "medium"
                    confidence_label = best_desc_label

            # ─── Priority 2: Match with Active PPPoE MAC (Hardware-Level 100%) ───
            if not matched_uname:
                matched_active = active_by_mac.get(clean_sn)
                if not matched_active and len(clean_sn) >= 6:
                    for mac_k, sess in active_by_mac.items():
                        if mac_k in clean_sn or clean_sn in mac_k or clean_sn[-12:] == mac_k or clean_sn[-6:] == mac_k[-6:]:
                            matched_active = sess
                            break

                if matched_active:
                    act_uname = matched_active.get("name")
                    if act_uname and act_uname not in matched_secrets_used:
                        matched_uname = act_uname
                        sec = secret_by_name.get(act_uname, {})
                        matched_cust_name = sec.get("comment") or clean_desc or act_uname
                        matched_profile = sec.get("profile") or "20 Mbps"
                        match_reason = "mac_match"
                        confidence = "high"
                        confidence_label = "🟢 100% Cocok MAC Hardware"

            # ─── Priority 3: Match with PPPoE Secret Caller-ID / Comment (SN 100%) ───
            if not matched_uname and clean_sn:
                matched_sec = secret_by_mac.get(clean_sn)
                if not matched_sec and len(clean_sn) >= 6:
                    for sec in secrets:
                        uname = sec.get("name")
                        if not uname or uname in matched_secrets_used:
                            continue
                        sec_cid = _clean(sec.get("caller_id") or sec.get("caller-id"))
                        sec_comment = _clean(sec.get("comment"))
                        sec_name = _clean(uname)
                        if (
                            (sec_cid and (clean_sn == sec_cid or clean_sn[-12:] == sec_cid or clean_sn[-6:] == sec_cid[-6:]))
                            or (clean_sn == sec_name or (len(clean_sn) >= 6 and clean_sn[-6:] == sec_name[-6:]))
                            or (sec_comment and (clean_sn in sec_comment or (len(clean_sn) >= 8 and clean_sn[-8:] in sec_comment)))
                        ):
                            matched_sec = sec
                            break

                if matched_sec:
                    uname = matched_sec.get("name")
                    if uname and uname not in matched_secrets_used:
                        matched_uname = uname
                        matched_cust_name = matched_sec.get("comment") or clean_desc or uname
                        matched_profile = matched_sec.get("profile") or "20 Mbps"
                        match_reason = "sn_match"
                        confidence = "high"
                        confidence_label = "🟢 100% Cocok Serial Number"

            # ─── Priority 4: Existing Link in DB ───
            if not matched_uname and existing_uname:
                matched_uname = existing_uname
                sec = secret_by_name.get(existing_uname, {})
                if sec:
                    matched_cust_name = sec.get("comment") or clean_desc or existing_uname
                    matched_profile = sec.get("profile") or "20 Mbps"
                match_reason = "existing"
                confidence = "high"
                confidence_label = "🔵 Sudah Tertaut Sebelumnya"

            if matched_uname:
                matched_secrets_used.add(matched_uname)

            # Final customer display name & profile
            if matched_cust_name:
                final_name = matched_cust_name
            elif clean_desc:
                final_name = clean_desc
            elif onu_raw_name and not onu_raw_name.startswith("ONU PON"):
                final_name = onu_raw_name
            else:
                final_name = f"ONU {pon_port} #{onu_id_int}"

            final_uname = matched_uname if matched_uname else ""
            final_profile = matched_profile

            if is_preview:
                preview_items.append({
                    "customer_id": onu.get("existing_id"),
                    "pon_port": pon_port,
                    "onu_id": onu_id_int,
                    "onu_sn": onu_sn,
                    "onu_model": onu_model,
                    "onu_name": onu_raw_name,
                    "clean_desc": clean_desc,
                    "current_pppoe": existing_uname or "",
                    "matched_uname": matched_uname or "",
                    "matched_cust_name": final_name,
                    "matched_profile": final_profile,
                    "match_reason": match_reason,
                    "confidence": confidence,
                    "confidence_label": confidence_label,
                    "selected": bool(matched_uname and match_reason != "none"),
                })
                continue

            # Telemetry from OLT
            rx_power = onu.get("rx_power")
            tx_power = onu.get("tx_power")
            olt_rx = onu.get("olt_rx")
            dist_km = onu.get("distance_km")
            opt_status = onu.get("status", "normal")

            if rx_power is None and primary_olt and not (payload and payload.get("items")):
                try:
                    opt = olt_service.fetch_onu_optical(primary_olt, pon_port, onu_id_int, onu_sn)
                    rx_power = opt["rx_power"]
                    tx_power = opt["tx_power"]
                    olt_rx = opt["olt_rx"]
                    dist_km = opt["distance_km"]
                    opt_status = opt["status"]
                except Exception:
                    pass

            try:
                cid, is_new = db.upsert_customer(
                    user_id=user["id"],
                    router_id=valid_router_id,
                    olt_id=primary_olt["id"] if primary_olt else None,
                    name=final_name,
                    pppoe_username=final_uname,
                    package_name=final_profile,
                    pon_port=pon_port,
                    onu_id=onu_id_int,
                    onu_sn=onu_sn,
                    onu_model=onu_model,
                    status="active",
                    last_rx_power=rx_power,
                    last_tx_power=tx_power,
                    last_olt_rx=olt_rx,
                    last_distance=dist_km,
                    last_optical_status=opt_status,
                )
                valid_customer_ids.append(cid)
                if is_new:
                    imported_count += 1
                else:
                    updated_count += 1
            except Exception as e:
                print(f"Error upserting customer {final_name}:", e)

        # Early return for Preview mode (never touches DB)
        if is_preview:
            high_count = sum(1 for it in preview_items if it.get("confidence") == "high")
            medium_count = sum(1 for it in preview_items if it.get("confidence") == "medium")
            unmatched_count = sum(1 for it in preview_items if it.get("confidence") == "none")
            return {
                "success": True,
                "preview": True,
                "total_onus": len(preview_items),
                "high_count": high_count,
                "medium_count": medium_count,
                "unmatched_count": unmatched_count,
                "total_secrets_available": len(secrets),
                "router_id": valid_router_id,
                "items": preview_items,
            }

        # 7. Clean up orphan/stale customer records that do not exist on the OLT (skip during sync_only)
        deleted_orphans = 0
        if not is_sync_only and valid_customer_ids:
            try:
                deleted_orphans = db.clean_unmatched_customers(
                    user["id"],
                    primary_olt["id"] if primary_olt else None,
                    valid_customer_ids,
                )
            except Exception as e:
                print("Warning: clean_unmatched_customers error:", e)

        # Re-deduplicate
        try:
            db.deduplicate_customers(user["id"])
        except Exception:
            pass

        # Calculate breakdown per PON port
        port_breakdown = {}
        for it in onus:
            p = it.get("pon_port") or "PON 1"
            port_breakdown[p] = port_breakdown.get(p, 0) + 1

        total_in_db = len(db.list_customers(user["id"]))

        # Detailed feedback message for the operator
        if not valid_router_id:
            status_msg = f"Sinkronisasi OLT selesai ({len(onus)} ONU). PERHATIAN: Tidak ada router MikroTik yang terhubung/dipilih, sehingga 0 akun PPPoE tertaut. Pilih router aktif di navbar atas."
        elif secret_fetch_error:
            status_msg = f"Sinkronisasi OLT selesai ({len(onus)} ONU), namun gagal membaca akun PPPoE dari MikroTik (Router #{valid_router_id}): {secret_fetch_error}. Pastikan API MikroTik aktif."
        elif len(secrets) == 0:
            status_msg = f"Sinkronisasi OLT selesai ({len(onus)} ONU). Ditemukan 0 akun PPPoE di MikroTik (Router #{valid_router_id}). Pastikan akun PPPoE sudah dibuat di PPP > Secrets MikroTik."
        elif len(matched_secrets_used) == 0:
            sample_u = ", ".join([str(s.get("name")) for s in secrets[:4]])
            status_msg = f"Sinkronisasi OLT selesai ({len(onus)} ONU). Ditemukan {len(secrets)} akun PPPoE di MikroTik #{valid_router_id}, tetapi belum ada yang cocok dengan nama/SN ONU (contoh akun di MikroTik: {sample_u}). Gunakan tombol 'Sync PPPoE' per baris untuk menautkan manual."
        else:
            status_msg = f"Berhasil! {len(matched_secrets_used)} dari {len(onus)} ONU terhubung ke akun PPPoE MikroTik ({len(secrets)} akun PPPoE tersedia di Router #{valid_router_id})."

        return {
            "success": True,
            "master_source": "OLT Physical ONUs",
            "total_onus_scanned": len(onus),
            "port_breakdown": port_breakdown,
            "total_secrets_available": len(secrets),
            "matched_with_mikrotik": len(matched_secrets_used),
            "imported_new": imported_count,
            "updated_existing": updated_count,
            "deleted_orphans": deleted_orphans,
            "total_customers": total_in_db,
            "message": status_msg,
        }
    except Exception as exc:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"Gagal auto scan: {str(exc)}")


@router.post("/customers/import-all-pppoe")
def import_all_pppoe(router_id: Optional[int] = Depends(_get_router_id), user: dict = Depends(get_current_user)):
    """Bulk import all unregistered PPPoE accounts at once into customers table."""
    return auto_scan_all_customers(router_id=router_id, user=user)


@router.post("/customers/sync-apply")
def apply_sync_bindings(
    payload: dict = Body(...),
    user: dict = Depends(get_current_user),
):
    """
    Apply user-approved PPPoE bindings from the preview dialog.
    """
    import re
    bindings = payload.get("bindings") or []
    if not bindings:
        return {"success": True, "applied": 0, "message": "Tidak ada binding yang dipilih."}

    applied = 0
    all_custs = db.list_customers(user["id"])
    cust_by_sn = {}
    for c in all_custs:
        raw_sn = c.get("onu_sn")
        if raw_sn:
            sn_clean = re.sub(r"[^A-Za-z0-9]", "", str(raw_sn)).upper()
            if sn_clean:
                cust_by_sn[sn_clean] = c

    for item in bindings:
        cid = item.get("customer_id")
        raw_sn = item.get("onu_sn")
        sn_clean = re.sub(r"[^A-Za-z0-9]", "", str(raw_sn)).upper() if raw_sn else ""
        uname = (item.get("pppoe_username") or item.get("matched_uname") or "").strip()
        cust_name = (item.get("name") or item.get("matched_cust_name") or "").strip()
        pkg = (item.get("package_name") or item.get("matched_profile") or "").strip()
        rid = item.get("router_id")

        if not cid and sn_clean and sn_clean in cust_by_sn:
            cid = cust_by_sn[sn_clean]["id"]

        if cid:
            updates = {}
            if uname:
                updates["pppoe_username"] = uname
            if cust_name:
                updates["name"] = cust_name
            if pkg:
                updates["package_name"] = pkg
            if rid:
                updates["router_id"] = rid
            if updates:
                ok = db.update_customer(cid, user["id"], **updates)
                if ok:
                    applied += 1

    return {
        "success": True,
        "applied": applied,
        "total": len(bindings),
        "message": f"Berhasil menautkan {applied} akun PPPoE ke data ONU pelanggan.",
    }


# ─── Backup Endpoints ───

@router.get("/backups")
def get_backups(
    router_id: Optional[int] = Query(None),
    user: dict = Depends(get_current_user),
):
    """List all backups for user with optional router filter."""
    return db.list_backups(user["id"], router_id=router_id)


@router.post("/backups/run")
def trigger_backup(
    payload: dict = Body(...),
    request: Request = None,
    user: dict = Depends(get_current_user),
):
    """
    Trigger manual router backup on-demand.
    payload: { router_id: int, backup_type: 'rsc' | 'backup' | 'both' }
    """
    router_id = payload.get("router_id")
    if not router_id:
        raise HTTPException(status_code=400, detail="router_id is required")
    backup_type = payload.get("backup_type", "both")
    if backup_type not in ("rsc", "backup", "both"):
        backup_type = "both"

    router = db.get_router_by_id(router_id, user["id"])
    if not router:
        raise HTTPException(status_code=404, detail="Router tidak ditemukan")

    try:
        record = backup_service.perform_router_backup(
            user_id=user["id"],
            router_id=router_id,
            backup_type=backup_type,
            trigger_type="manual",
        )
        ip = request.client.host if request and request.client else None
        db.log_audit(
            user_id=user["id"],
            action="BACKUP_MANUAL",
            endpoint="/api/backups/run",
            target=router.get("name"),
            details={"backup_id": record.get("id"), "filename": record.get("filename"), "status": record.get("status")},
            ip_address=ip,
        )
        if record.get("status") == "failed":
            err_detail = record.get("error_message") or "Pencadangan gagal dari router (lihat log server)"
            raise HTTPException(status_code=500, detail=f"Gagal melakukan backup: {err_detail}")
        return record
    except HTTPException:
        raise
    except Exception as e:
        err_msg = getattr(e, "message", None) or str(e) or repr(e)
        raise HTTPException(status_code=500, detail=f"Error saat backup: {err_msg}")


@router.get("/backups/settings")
def get_backup_settings(user: dict = Depends(get_current_user)):
    """Get weekly auto backup settings."""
    return db.get_backup_settings(user["id"])


@router.put("/backups/settings")
def update_backup_settings(
    payload: dict = Body(...),
    request: Request = None,
    user: dict = Depends(get_current_user),
):
    """Update weekly auto backup settings."""
    enabled = bool(payload.get("enabled", True))
    schedule_day = int(payload.get("schedule_day", 6))  # 0=Monday ... 6=Sunday
    schedule_hour = int(payload.get("schedule_hour", 2))
    schedule_minute = int(payload.get("schedule_minute", 0))
    backup_type = str(payload.get("backup_type", "both"))
    retention_count = int(payload.get("retention_count", 8))

    res = db.update_backup_settings(
        user_id=user["id"],
        enabled=enabled,
        schedule_day=schedule_day,
        schedule_hour=schedule_hour,
        schedule_minute=schedule_minute,
        backup_type=backup_type,
        retention_count=retention_count,
    )
    # Recalculate next_run_at
    next_run = backup_service.compute_next_run(schedule_day, schedule_hour, schedule_minute)
    db.update_backup_schedule_timestamps(user["id"], next_run_at=next_run)
    res["next_run_at"] = next_run.isoformat()

    ip = request.client.host if request and request.client else None
    db.log_audit(
        user_id=user["id"],
        action="BACKUP_SETTINGS_UPDATE",
        endpoint="/api/backups/settings",
        target="Backup Scheduler",
        details=payload,
        ip_address=ip,
    )
    return res


@router.get("/backups/stats")
def get_backup_stats(user: dict = Depends(get_current_user)):
    """Get backup storage and summary statistics."""
    return db.get_backup_stats(user["id"])


@router.get("/backups/{backup_id}/download")
def download_backup_file(backup_id: int, user: dict = Depends(get_current_user)):
    """Download backup file directly."""
    record = db.get_backup_by_id(backup_id, user["id"])
    if not record or not record.get("file_path"):
        raise HTTPException(status_code=404, detail="File backup tidak ditemukan di database")
    
    file_path = record["file_path"]
    if not os.path.exists(file_path):
        raise HTTPException(status_code=404, detail="File fisik backup tidak ditemukan di penyimpanan server")
    
    filename = record.get("filename") or os.path.basename(file_path)
    return FileResponse(
        path=file_path,
        filename=filename,
        media_type="application/octet-stream",
    )


@router.get("/backups/{backup_id}/preview")
def preview_backup_file(backup_id: int, user: dict = Depends(get_current_user)):
    """Preview readable text for .rsc script backup."""
    record = db.get_backup_by_id(backup_id, user["id"])
    if not record or not record.get("file_path"):
        raise HTTPException(status_code=404, detail="Backup record not found")
    
    file_path = record["file_path"]
    if not os.path.exists(file_path):
        raise HTTPException(status_code=404, detail="File tidak ditemukan di server")
    
    if not file_path.endswith(".rsc"):
        return {
            "is_text": False,
            "filename": record["filename"],
            "message": "File ini adalah binary backup / zip. Hanya file script .rsc yang dapat dipratinjau dalam teks.",
        }

    try:
        # Read up to 100KB for preview safety
        with open(file_path, "r", encoding="utf-8", errors="replace") as f:
            content = f.read(102400)
            is_truncated = f.read(1) != ""
        return {
            "is_text": True,
            "filename": record["filename"],
            "content": content,
            "truncated": is_truncated,
            "size": record.get("file_size"),
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Gagal membaca file: {str(e)}")


@router.delete("/backups/{backup_id}")
def delete_backup(backup_id: int, request: Request = None, user: dict = Depends(get_current_user)):
    """Delete backup from filesystem and database."""
    record = db.get_backup_by_id(backup_id, user["id"])
    if not record:
        raise HTTPException(status_code=404, detail="Backup tidak ditemukan")

    file_path = record.get("file_path")
    if file_path and os.path.exists(file_path):
        try:
            os.remove(file_path)
        except Exception as e:
            print("Warning: unable to delete physical file:", e)

    deleted = db.delete_backup_record(backup_id, user["id"])
    ip = request.client.host if request and request.client else None
    db.log_audit(
        user_id=user["id"],
        action="BACKUP_DELETE",
        endpoint=f"/api/backups/{backup_id}",
        target=record.get("filename"),
        details={"backup_id": backup_id, "filename": record.get("filename")},
        ip_address=ip,
    )
    return {"success": True, "message": "File backup berhasil dihapus", "record": deleted}


# ─── GenieACS Integration Endpoints ───

class GenieAcsSettingsUpdate(BaseModel):
    enabled: bool = True
    url: str = "http://192.168.1.10:7557"
    auth_enabled: bool = False
    username: Optional[str] = ""
    password: Optional[str] = ""
    timeout_sec: int = 10


class GenieAcsTestRequest(BaseModel):
    url: Optional[str] = None
    auth_enabled: Optional[bool] = None
    username: Optional[str] = None
    password: Optional[str] = None
    timeout_sec: Optional[int] = 6


@router.get("/genieacs/settings")
def get_genieacs_settings_route(user: dict = Depends(get_current_user)):
    """Retrieve GenieACS configuration for current user."""
    settings = db.get_genieacs_settings(user["id"])
    if settings and settings.get("password"):
        settings["has_password"] = True
        settings["password"] = "••••••••"
    else:
        if settings:
            settings["has_password"] = False
    return settings


@router.put("/genieacs/settings")
def update_genieacs_settings_route(
    payload: GenieAcsSettingsUpdate,
    request: Request = None,
    user: dict = Depends(get_current_user),
):
    """Save GenieACS settings."""
    from . import genieacs_service
    clean_url = genieacs_service.normalize_url(payload.url)

    pwd = payload.password if payload.password and payload.password != "••••••••" else ""
    updated = db.update_genieacs_settings(
        user_id=user["id"],
        enabled=payload.enabled,
        url=clean_url,
        auth_enabled=payload.auth_enabled,
        username=payload.username or "",
        password=pwd,
        timeout_sec=payload.timeout_sec or 10,
    )
    ip = request.client.host if request and request.client else None
    db.log_audit(
        user_id=user["id"],
        action="GENIEACS_CONFIG_UPDATE",
        endpoint="/api/genieacs/settings",
        target=clean_url,
        details={"enabled": payload.enabled, "url": clean_url, "auth_enabled": payload.auth_enabled},
        ip_address=ip,
    )
    if updated.get("password"):
        updated["has_password"] = True
        updated["password"] = "••••••••"
    return updated


@router.post("/genieacs/test")
def test_genieacs_connection_route(
    payload: Optional[GenieAcsTestRequest] = None,
    user: dict = Depends(get_current_user),
):
    """Test connectivity to GenieACS NBI."""
    from . import genieacs_service

    settings = db.get_genieacs_settings(user["id"])
    url = (payload.url if payload and payload.url is not None else settings.get("url")) or ""
    auth_enabled = payload.auth_enabled if payload and payload.auth_enabled is not None else bool(settings.get("auth_enabled"))
    username = (payload.username if payload and payload.username is not None else settings.get("username")) or ""

    password = ""
    if payload and payload.password and payload.password != "••••••••":
        password = payload.password
    else:
        password = settings.get("password") or ""

    timeout = (payload.timeout_sec if payload and payload.timeout_sec else settings.get("timeout_sec")) or 6

    res = genieacs_service.test_connection(
        url=url,
        auth_enabled=auth_enabled,
        username=username,
        password=password,
        timeout=timeout,
    )
    if res.get("success"):
        db.update_genieacs_status(user["id"], status="online", count=res.get("device_count", 0), error=None)
    else:
        db.update_genieacs_status(user["id"], status="error", count=0, error=res.get("message"))
    return res


@router.get("/genieacs/devices")
def list_genieacs_devices_route(user: dict = Depends(get_current_user)):
    """Fetch parsed device inventory from GenieACS."""
    from . import genieacs_service

    settings = db.get_genieacs_settings(user["id"])
    if not settings or not settings.get("enabled"):
        return {"devices": [], "total": 0, "status": "disabled", "message": "GenieACS belum diaktifkan"}

    url = settings.get("url") or ""
    auth_enabled = bool(settings.get("auth_enabled"))
    username = settings.get("username") or ""
    password = settings.get("password") or ""
    timeout = int(settings.get("timeout_sec") or 15)

    raw_devices = genieacs_service.fetch_devices(url, auth_enabled, username, password, timeout)
    parsed = [genieacs_service.parse_device(d) for d in raw_devices]
    db.update_genieacs_status(user["id"], status="online", count=len(parsed), error=None)
    return {"devices": parsed, "total": len(parsed), "status": "online"}


@router.post("/genieacs/sync-to-customers")
def sync_genieacs_to_customers_route(user: dict = Depends(get_current_user)):
    """
    Directly sync PPPoE usernames from GenieACS to customers matching by ONU Serial Number.
    """
    from . import genieacs_service

    settings = db.get_genieacs_settings(user["id"])
    if not settings or not settings.get("enabled"):
        raise HTTPException(status_code=400, detail="GenieACS belum diaktifkan dalam pengaturan")

    acs_map = genieacs_service.get_user_acs_mapping(user["id"])
    if not acs_map:
        return {"success": False, "message": "Tidak ada data perangkat yang ditemukan di GenieACS atau koneksi gagal", "updated_count": 0}

    customers = db.list_customers(user["id"])
    updated_count = 0
    matched_items = []

    for c in customers:
        raw_sn = c.get("onu_sn")
        if not raw_sn:
            continue
        clean_sn = genieacs_service._clean_sn(raw_sn)
        acs_item = (
            acs_map.get(clean_sn)
            or (acs_map.get(clean_sn[-12:]) if len(clean_sn) >= 12 else None)
            or (acs_map.get(clean_sn[-8:]) if len(clean_sn) >= 8 else None)
            or (acs_map.get(clean_sn[-6:]) if len(clean_sn) >= 6 else None)
        )
        if acs_item and acs_item.get("pppoe_username"):
            acs_uname = acs_item["pppoe_username"]
            if c.get("pppoe_username") != acs_uname:
                db.update_customer(
                    user_id=user["id"],
                    customer_id=c["id"],
                    pppoe_username=acs_uname,
                    onu_model=acs_item.get("model") or c.get("onu_model"),
                )
                updated_count += 1
                matched_items.append({
                    "customer_id": c["id"],
                    "customer_name": c.get("name"),
                    "onu_sn": raw_sn,
                    "pppoe_username": acs_uname,
                })

    return {
        "success": True,
        "message": f"Berhasil sinkronisasi {updated_count} pelanggan dari data GenieACS TR-069",
        "updated_count": updated_count,
        "total_customers": len(customers),
        "total_acs_devices": settings.get("device_count", len(acs_map)),
        "updated_items": matched_items[:20],
    }





