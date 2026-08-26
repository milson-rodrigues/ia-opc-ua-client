import uuid
import logging
from flask import Blueprint, request, jsonify
from opcua_backend.core.manager import get_manager, ServerConfig

log = logging.getLogger("opcua.api")
api = Blueprint("api", __name__, url_prefix="/api/v1")


def ok(data=None):
    r = {"ok": True}
    if data is not None:
        r["data"] = data
    return jsonify(r)

def err(msg, code=400):
    return jsonify({"ok": False, "error": msg}), code


def _safe_err(e, code=503):
    """v9.9.7: erro nunca vazio — repr como fallback para asyncua exceptions."""
    msg = str(e) or repr(e) or "Unknown OPC error"
    return err(msg, code)


def _check_shutdown():
    """T08: Verifica se shutdown está em andamento.
    
    Se sim, retorna erro 503 (Service Unavailable).
    Usado para bloquear operações que dependem do event loop durante shutdown.
    """
    mgr = get_manager()
    if mgr._shutdown_in_progress:
        return True
    return False


@api.route("/status", methods=["GET"])
def get_status():
    """v9.9.7: Estado real de todas as sessões OPC UA (fonte de verdade)."""
    try:
        return ok(get_manager().get_status())
    except Exception as e:
        return err(str(e))


@api.route("/health")
def health():
    return ok({"status": "running", "version": "2.0-asyncua"})


@api.route("/viewer/events", methods=["POST"])
def viewer_event():
    body = request.get_json(force=True) or {}
    event = str(body.get("event") or "VIEWER_EVENT")
    details = body.get("details") or {}
    if not isinstance(details, dict):
        details = {"value": str(details)}
    log.info("%s %s", event, details)
    return ok()


@api.route("/servers", methods=["GET"])
def list_servers():
    return ok(get_manager().list_servers())


@api.route("/servers", methods=["POST"])
def add_server():
    body = request.get_json(force=True) or {}
    url  = body.get("endpointUrl", "").strip()
    if not url:
        return err("endpointUrl é obrigatório")
    cfg = ServerConfig(
        server_id    = body.get("serverId") or str(uuid.uuid4()),
        name         = body.get("name") or url,
        endpoint_url = url,
        username     = body.get("username") or None,
        password     = body.get("password") or None,
        auto_connect = bool(body.get("autoConnect", False)),
        security_mode = body.get("securityMode") or "auto",
        cert_profile  = body.get("certProfile", "default"),
    )
    srv = get_manager().add_server(cfg)
    return jsonify({"ok": True, "data": srv.to_dict()}), 201


@api.route("/servers/<server_id>", methods=["GET"])
def get_server(server_id):
    srv = get_manager().get_server(server_id)
    return ok(srv.to_dict()) if srv else err("Não encontrado", 404)


@api.route("/servers/<server_id>", methods=["PUT"])
def update_server(server_id):
    """Edita nome, endpoint e opções de um servidor existente.
    T07: Route through ConnectionManager to avoid race with async connect.
    T08: Bloqueia durante shutdown."""
    if _check_shutdown():
        return err("Shutdown in progress", 503)
    try:
        body = request.get_json(force=True) or {}
        result = get_manager().update_server(server_id, body)
        return ok(result)
    except Exception as e:
        return err(str(e), 404)


@api.route("/servers/<server_id>", methods=["DELETE"])
def delete_server(server_id):
    get_manager().remove_server(server_id)
    return ok({"deleted": server_id})


@api.route("/servers/<server_id>/connect", methods=["POST"])
def connect_server(server_id):
    """T08: Bloqueia durante shutdown."""
    if _check_shutdown():
        return err("Shutdown in progress", 503)
    try:
        get_manager().connect(server_id)
        return ok()
    except ValueError as e:
        return err(str(e), 404)
    except Exception as e:
        log.error(f"Connect [{server_id}]: {str(e) or repr(e)}")
        return _safe_err(e, 503)


@api.route("/servers/<server_id>/disconnect", methods=["POST"])
def disconnect_server(server_id):
    """T08: Bloqueia durante shutdown."""
    if _check_shutdown():
        return err("Shutdown in progress", 503)
    try:
        get_manager().disconnect(server_id)
        return ok()
    except Exception as e:
        return err(str(e))


@api.route("/servers/<server_id>/browse/root")
def browse_root(server_id):
    """T08: Bloqueia durante shutdown."""
    if _check_shutdown():
        return err("Shutdown in progress", 503)
    try:
        return ok(get_manager().browse(server_id, None))
    except ValueError as e: return err(str(e), 404)
    except ConnectionError as e: return err(str(e), 503)
    except Exception as e: return err(str(e), 500)


@api.route("/servers/<server_id>/browse")
def browse(server_id):
    """T08: Bloqueia durante shutdown."""
    if _check_shutdown():
        return err("Shutdown in progress", 503)
    node_id = request.args.get("nodeId")
    try:
        return ok(get_manager().browse(server_id, node_id))
    except ValueError as e: return err(str(e), 404)
    except ConnectionError as e: return err(str(e), 503)
    except Exception as e: return err(str(e), 500)


@api.route("/servers/<server_id>/read", methods=["POST"])
def read_values(server_id):
    """T08: Bloqueia durante shutdown."""
    if _check_shutdown():
        return err("Shutdown in progress", 503)
    body     = request.get_json(force=True) or {}
    node_ids = body.get("nodeIds", [])
    if not node_ids:
        return err("nodeIds é obrigatório")
    try:
        return ok(get_manager().read_values(server_id, node_ids))
    except Exception as e:
        return err(str(e), 503)


@api.route("/servers/<server_id>/node", methods=["GET"])
def get_node_value(server_id):
    """Ler valor + atributos de um nó específico.
    T08: Bloqueia durante shutdown."""
    if _check_shutdown():
        return err("Shutdown in progress", 503)
    node_id = request.args.get("nodeId")
    if not node_id:
        return err("nodeId é obrigatório")
    try:
        data = get_manager().read_node(server_id, node_id)
        return ok(data)
    except ValueError as e: return err(str(e), 404)
    except ConnectionError as e: return err(str(e), 503)
    except Exception as e: return err(str(e), 500)


@api.route("/servers/<server_id>/export/csv", methods=["GET"])
def export_csv(server_id):
    """Exportar address space completo como CSV.
    T08: Bloqueia durante shutdown."""
    if _check_shutdown():
        return err("Shutdown in progress", 503)
    node_id = request.args.get("nodeId")  # opcional - nó raiz
    try:
        import io, csv
        from flask import Response
        rows = get_manager().export_nodes(server_id, node_id)
        buf = io.StringIO()
        writer = csv.writer(buf)
        writer.writerow(["NodeId", "DisplayName", "NodeClass", "Value", "DataType", "Path"])
        for r in rows:
            writer.writerow([
                r.get("nodeId",""), r.get("displayName",""),
                r.get("nodeClass",""), r.get("value",""),
                r.get("dataType",""), r.get("path",""),
            ])
        buf.seek(0)
        return Response(
            buf.getvalue(),
            mimetype="text/csv",
            headers={"Content-Disposition": "attachment; filename=opc_export.csv"}
        )
    except ValueError as e: return err(str(e), 404)
    except ConnectionError as e: return err(str(e), 503)
    except Exception as e: return err(str(e), 500)


@api.route("/discover", methods=["POST"])
def discover():
    """T08: Bloqueia durante shutdown."""
    if _check_shutdown():
        return err("Shutdown in progress", 503)
    body = request.get_json(force=True) or {}
    url  = body.get("discoveryUrl", "").strip()
    if not url:
        return err("discoveryUrl é obrigatório")
    try:
        eps = get_manager().discover_servers(url)
        return ok(eps)
    except Exception as e:
        log.warning(f"Discovery [{url}]: {e}")
        return err(f"Discovery falhou: {e}", 502)
