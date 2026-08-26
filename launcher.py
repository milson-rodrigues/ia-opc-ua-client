"""
IaOpcUaClient - Launcher
Python + asyncua (opcua-asyncio) - compativel com Python 3.11
"""

import os, sys, threading, time, socket, logging, webbrowser, subprocess, atexit
from datetime import datetime

# ── Ocultar console imediatamente (modo manager) ─────────────
if getattr(sys, "frozen", False) and "--service" not in sys.argv:
    try:
        import ctypes
        hwnd = ctypes.windll.kernel32.GetConsoleWindow()
        if hwnd:
            ctypes.windll.user32.ShowWindow(hwnd, 0)
    except: pass

# ── Dirs ─────────────────────────────────────────────────────
if getattr(sys, "frozen", False):
    BASE_DIR   = os.path.dirname(sys.executable)
    BUNDLE_DIR = sys._MEIPASS
    EXE_PATH   = sys.executable
else:
    BASE_DIR   = os.path.dirname(os.path.abspath(__file__))
    BUNDLE_DIR = BASE_DIR
    EXE_PATH   = os.path.abspath(__file__)

if BUNDLE_DIR not in sys.path:
    sys.path.insert(0, BUNDLE_DIR)

WWWROOT     = os.path.join(BUNDLE_DIR, "wwwroot")
HTTP_PORT   = 5000
ALLOWED_CORS_ORIGINS = {
    f"http://localhost:{HTTP_PORT}",
    f"http://127.0.0.1:{HTTP_PORT}",
}
APP_NAME    = "IaOpcUaClient"
SERVICE_SHUTDOWN_FORCE_TIMEOUT_SECONDS = 60
SVC_NAME    = "IaOpcUaClient"
SVC_DISPLAY = "IaOpcUaClient - Backend"
SVC_DESC    = "IaOpcUaClient - IvSolutions"
IS_SERVICE  = "--service" in sys.argv
_FLASK_SERVER = None
_FLASK_THREAD = None

# ── Log ──────────────────────────────────────────────────────
_START      = datetime.now()
_LOG_FOLDER = os.path.join(BASE_DIR, "Logs")
_LOG_FILE   = os.path.join(_LOG_FOLDER, _START.strftime("%Y-%m-%d %H%M%S") + "_Log.txt")
_LOG_NAME   = os.path.basename(_LOG_FILE)
os.makedirs(_LOG_FOLDER, exist_ok=True)

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)-8s] %(name)s: %(message)s",
    datefmt="%Y-%m-%d %H:%M:%S",
    handlers=[logging.FileHandler(_LOG_FILE, encoding="utf-8")]
)
_log = logging.getLogger("launcher")
logging.getLogger("asyncua").setLevel(logging.WARNING)
logging.getLogger("werkzeug").setLevel(logging.ERROR)

# ════════════════════════════════════════════════════════════
# SINGLE INSTANCE
# Usa CreateMutex Win32 com nome global.
# Modo servico: nao aplica (SCM garante).
# ════════════════════════════════════════════════════════════
_MUTEX_HANDLE = None
MUTEX_NAME    = "Global\\IaOpcUaClient_SingleInstance"

def acquire_single_instance():
    """
    Cria mutex global nomeado.
    Retorna True  -> esta instancia adquiriu o mutex, pode continuar.
    Retorna False -> outra instancia ja existe, deve encerrar.
    """
    global _MUTEX_HANDLE
    if IS_SERVICE:
        return True  # SCM garante single instance para servicos
    try:
        import ctypes
        kernel32          = ctypes.windll.kernel32
        _MUTEX_HANDLE     = kernel32.CreateMutexW(None, True, MUTEX_NAME)
        last_error        = kernel32.GetLastError()
        ERROR_ALREADY_EXISTS = 183
        if last_error == ERROR_ALREADY_EXISTS:
            if _MUTEX_HANDLE:
                kernel32.CloseHandle(_MUTEX_HANDLE)
                _MUTEX_HANDLE = None
            return False
        return True
    except Exception as e:
        _log.warning(f"Mutex indisponivel ({e}), continuando sem single-instance.")
        return True

def release_single_instance():
    """Libera o mutex ao encerrar."""
    global _MUTEX_HANDLE
    if _MUTEX_HANDLE:
        try:
            import ctypes
            ctypes.windll.kernel32.ReleaseMutex(_MUTEX_HANDLE)
            ctypes.windll.kernel32.CloseHandle(_MUTEX_HANDLE)
        except: pass
        _MUTEX_HANDLE = None

def bring_existing_to_front():
    """Abre o navegador na instancia existente em vez de falhar silenciosamente."""
    if port_open(HTTP_PORT):
        try:
            webbrowser.open(f"http://localhost:{HTTP_PORT}")
        except: pass

# ════════════════════════════════════════════════════════════
# ENCERRAMENTO LIMPO
# ════════════════════════════════════════════════════════════
def _cleanup():
    """Chamado pelo atexit — libera recursos antes de sair.
    
    T08: Executa shutdown coordenado do ConnectionManager, depois libera mutex.
    ConnectionManager pode não ter sido inicializado (app não subiu),
    então verificamos antes de chamar shutdown.
    """
    _log.info("Encerrando: liberando recursos...")
    
    # T08: Shutdown coordenado do ConnectionManager (se inicializado)
    try:
        from opcua_backend.core.manager import _manager
        if _manager is not None:
            _log.info("Encerrando: shutdown do ConnectionManager...")
            _manager.shutdown()
            _log.info("Encerrando: ConnectionManager encerrado")
    except Exception as e:
        _log.warning(f"Erro durante shutdown do ConnectionManager: {e}")
    
    # Libera mutex single-instance
    release_single_instance()
    _log.info("Encerrado.")

atexit.register(_cleanup)

# ════════════════════════════════════════════════════════════
# sc.exe helpers
# ════════════════════════════════════════════════════════════
def _sc(*a):
    try:
        r = subprocess.run(["sc.exe"] + list(a), capture_output=True, text=True,
                           timeout=20, creationflags=subprocess.CREATE_NO_WINDOW)
        # v9.9.7: incluir stderr para capturar "[SC] StartService FAILED N"
        out = (r.stdout.strip() + ("\n" + r.stderr.strip() if r.stderr.strip() else "")).strip()
        return r.returncode, out
    except Exception as e: return -1, str(e)

def _denied(c, o): return c == 5 or "ACCESS" in o.upper() or "DENIED" in o.upper()

def svc_status():
    c, o = _sc("query", SVC_NAME)
    if c != 0: return "NOT_FOUND"
    u = o.upper()
    if "RUNNING" in u:       return "RUNNING"
    if "STOPPED" in u:       return "STOPPED"
    if "START_PENDING" in u: return "STARTING"
    if "STOP_PENDING"  in u: return "STOPPING"
    return "STOPPED"

def _svc_wait_for(expected, timeout=20):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if svc_status() == expected:
            return True
        time.sleep(0.5)
    return svc_status() == expected

def svc_get_binpath():
    """Retorna o binPath atual do serviço ou '' se não instalado."""
    c, o = _sc("qc", SVC_NAME)
    if c != 0:
        return ""
    for line in o.splitlines():
        if "BINARY_PATH_NAME" in line or "CAMINHO_PARA_O_ARQUIVO_BINARIO" in line:
            # formato: "BINARY_PATH_NAME  : C:\path\exe.exe --service"
            parts = line.split(":", 1)
            if len(parts) == 2:
                return parts[1].strip()
    return ""

def svc_install():
    bp_new = f'"{EXE_PATH}" --service'
    st = svc_status()

    if st != "NOT_FOUND":
        # Serviço existe — verificar se binPath está correto
        bp_cur = svc_get_binpath()
        exe_in_path = EXE_PATH.replace("\\", "/").lower()
        exe_in_cur  = bp_cur.replace("\\", "/").lower()

        if exe_in_path in exe_in_cur:
            # Caminho já correto, nada a fazer
            return False, f"Servico '{SVC_NAME}' ja instalado e apontando para o EXE correto."

        # Caminho desatualizado (ex: EXE antigo) — recriar automaticamente
        _log.warning(f"binPath desatualizado: '{bp_cur}' → recriando servico...")
        if st == "RUNNING":
            c_stop, o_stop = _sc("stop", SVC_NAME)
            _log.info(f"SERVICE_STOP command=sc.exe stop {SVC_NAME} code={c_stop} result={o_stop}")
            if c_stop not in (0, 1062) or not _svc_wait_for("STOPPED"):
                return False, f"Nao foi possivel parar o servico antes da reinstalacao (code={c_stop}): {o_stop}"
        c_delete, o_delete = _sc("delete", SVC_NAME)
        _log.info(f"SERVICE_DELETE command=sc.exe delete {SVC_NAME} code={c_delete} result={o_delete}")
        if c_delete != 0:
            if _denied(c_delete, o_delete): return False, f"Acesso negado ao remover servico (code={c_delete}): {o_delete}"
            return False, f"Erro ao remover servico (code={c_delete}): {o_delete}"
        if not _svc_wait_for("NOT_FOUND"):
            return False, "Servico antigo nao foi removido do SCM dentro do prazo."

    _log.info(f"Instalando: {SVC_NAME} -> {bp_new}")
    c, o = _sc("create", SVC_NAME, "binPath=", bp_new,
                "DisplayName=", SVC_DISPLAY, "start=", "auto", "type=", "own")
    if c != 0:
        if _denied(c, o): return False, "Acesso negado. Execute como Administrador."
        return False, f"Erro (code={c}):\n{o}"
    _sc("description", SVC_NAME, SVC_DESC)
    _log.info("Servico instalado.")
    return True, f"Servico '{SVC_NAME}' instalado!\nClique em Iniciar Servico."

def svc_uninstall():
    st = svc_status()
    if st == "NOT_FOUND": return False, "Servico nao instalado."
    if st == "RUNNING":
        c_stop, o_stop = _sc("stop", SVC_NAME)
        _log.info(f"SERVICE_STOP command=sc.exe stop {SVC_NAME} code={c_stop} result={o_stop}")
        if c_stop not in (0, 1062) or not _svc_wait_for("STOPPED"):
            return False, f"Nao foi possivel parar o servico antes da remocao (code={c_stop}): {o_stop}"
    c, o = _sc("delete", SVC_NAME)
    _log.info(f"SERVICE_DELETE command=sc.exe delete {SVC_NAME} code={c} result={o}")
    if c != 0:
        if _denied(c, o): return False, f"Acesso negado (code={c}): {o}"
        return False, f"Erro: {o}"
    if not _svc_wait_for("NOT_FOUND"):
        return False, "Servico nao foi removido do SCM dentro do prazo."
    _log.info("Servico desinstalado.")
    return True, f"Servico '{SVC_NAME}' desinstalado."

def svc_start():
    st = svc_status()
    if st == "NOT_FOUND": return False, "Servico nao instalado."
    if st == "RUNNING":   return True,  "Servico ja em execucao."
    c, o = _sc("start", SVC_NAME)
    _log.info(f"SERVICE_START command=sc.exe start {SVC_NAME} code={c} result={o}")
    if c not in (0, 1056):
        if _denied(c, o): return False, f"Acesso negado (code={c}): {o}"
        return False, f"Erro: {o}"
    if _svc_wait_for("RUNNING"):
        _log.info("Servico iniciado.")
        return True, f"Servico '{SVC_NAME}' iniciado!"
    return False, "Timeout: nao ficou RUNNING em 20s."

def svc_stop():
    st = svc_status()
    if st == "NOT_FOUND": return False, "Servico nao instalado."
    if st == "STOPPED":   return True,  "Servico ja parado."
    c, o = _sc("stop", SVC_NAME)
    _log.info(f"SERVICE_STOP command=sc.exe stop {SVC_NAME} code={c} result={o}")
    if c not in (0, 1062):
        if _denied(c, o): return False, f"Acesso negado (code={c}): {o}"
        return False, f"Erro: {o}"
    if _svc_wait_for("STOPPED"):
        _log.info("Servico parado.")
        return True, f"Servico '{SVC_NAME}' parado."
    return False, "Timeout."

# ════════════════════════════════════════════════════════════
# Log reader
# ════════════════════════════════════════════════════════════
def read_lines(path, n=300):
    try:
        if not os.path.exists(path): return []
        with open(path, encoding="utf-8", errors="replace") as f:
            return [l.rstrip() for l in f.readlines()[-n:]]
    except Exception as e: return [f"Erro: {e}"]

def list_sessions():
    try:
        files = sorted([f for f in os.listdir(_LOG_FOLDER)
                        if f.endswith("_Log.txt")], reverse=True)[:30]
        return [{"name": f,
                 "size": os.path.getsize(os.path.join(_LOG_FOLDER, f)),
                 "modified": datetime.fromtimestamp(
                     os.path.getmtime(os.path.join(_LOG_FOLDER, f))
                 ).strftime("%Y-%m-%d %H:%M:%S")} for f in files]
    except: return []

def port_open(port):
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=0.5): return True
    except: return False

# ════════════════════════════════════════════════════════════
# Flask
# ════════════════════════════════════════════════════════════
def shutdown_flask_server():
    global _FLASK_SERVER, _FLASK_THREAD
    if _FLASK_SERVER is not None:
        try:
            _log.info("Solicitando shutdown do servidor Flask...")
            _FLASK_SERVER.shutdown()
        except Exception as e:
            _log.warning(f"Shutdown do Flask falhou: {e}")
        try:
            _FLASK_SERVER.server_close()
        except Exception as e:
            _log.warning(f"server_close do Flask falhou: {e}")
        _FLASK_SERVER = None

    if _FLASK_THREAD is not None and _FLASK_THREAD.is_alive():
        _FLASK_THREAD.join(timeout=10)
    _FLASK_THREAD = None


def start_flask():
    global _FLASK_SERVER, _FLASK_THREAD
    _FLASK_THREAD = threading.current_thread()
    try:
        from opcua_backend.api.routes import api as opc_api
        from flask import Flask, send_from_directory, jsonify, request
        from werkzeug.serving import make_server

        app = Flask(__name__)
        app.config["JSON_SORT_KEYS"] = False
        app.register_blueprint(opc_api)

        @app.after_request
        def cors(r):
            origin = request.headers.get("Origin")
            if origin in ALLOWED_CORS_ORIGINS:
                r.headers["Access-Control-Allow-Origin"] = origin
                r.headers["Access-Control-Allow-Methods"] = "GET,POST,PUT,DELETE,OPTIONS"
                r.headers["Access-Control-Allow-Headers"] = "Content-Type,Authorization"
                r.headers["Vary"] = "Origin"
            return r

        @app.route("/api/service/status")
        def api_svc_status():
            st = svc_status()
            return jsonify({"service": SVC_NAME, "status": st,
                            "running": st == "RUNNING", "installed": st != "NOT_FOUND",
                            "exePath": EXE_PATH, "logFile": _LOG_NAME,
                            "timestamp": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
                            "mode": "service" if IS_SERVICE else "manager"})

        @app.route("/api/service/install",   methods=["POST", "OPTIONS"])
        def api_install():
            if request.method == "OPTIONS": return "", 204
            ok, msg = svc_install()
            return jsonify({"success": ok, "message": msg, "status": svc_status()})

        @app.route("/api/service/uninstall", methods=["POST", "OPTIONS"])
        def api_uninstall():
            if request.method == "OPTIONS": return "", 204
            ok, msg = svc_uninstall()
            return jsonify({"success": ok, "message": msg, "status": svc_status()})

        @app.route("/api/service/start",     methods=["POST", "OPTIONS"])
        def api_start():
            if request.method == "OPTIONS": return "", 204
            ok, msg = svc_start()
            return jsonify({"success": ok, "message": msg, "status": svc_status()})

        @app.route("/api/service/stop",      methods=["POST", "OPTIONS"])
        def api_stop():
            if request.method == "OPTIONS": return "", 204
            ok, msg = svc_stop()
            return jsonify({"success": ok, "message": msg, "status": svc_status()})

        @app.route("/api/service/logs")
        def api_logs():
            return jsonify({"file": _LOG_NAME, "lines": read_lines(_LOG_FILE)})

        @app.route("/api/service/logs/sessions")
        def api_sessions(): return jsonify(list_sessions())

        @app.route("/api/service/logs/file/<n>")
        def api_log_file(name):
            if ".." in name or "/" in name or "\\" in name:
                return jsonify({"error": "invalid"}), 400
            return jsonify({"file": name,
                            "lines": read_lines(os.path.join(_LOG_FOLDER, name))})

        @app.route("/")
        def index():
            idx = os.path.join(WWWROOT, "index.html")
            return send_from_directory(WWWROOT, "index.html") if os.path.exists(idx) \
                   else (f"<h2>{APP_NAME}</h2>", 200)

        @app.route("/<path:fn>")
        def static_f(fn):
            p = os.path.join(WWWROOT, fn)
            return send_from_directory(WWWROOT, fn) if os.path.exists(p) \
                   else (jsonify({"error": "not found"}), 404)

        _log.info(f"Flask: http://0.0.0.0:{HTTP_PORT}")
        _FLASK_SERVER = make_server("0.0.0.0", HTTP_PORT, app, threaded=True)
        _FLASK_SERVER.serve_forever()

    except Exception as e:
        _log.error(f"Erro fatal: {e}", exc_info=True)
    finally:
        if _FLASK_SERVER is not None:
            try:
                _FLASK_SERVER.server_close()
            except Exception:
                pass
            _FLASK_SERVER = None
        _FLASK_THREAD = None

# ════════════════════════════════════════════════════════════
# Modo Servico Windows (pywin32)
# ════════════════════════════════════════════════════════════
def run_as_service():
    try:
        import win32serviceutil, win32service, win32event, servicemanager

        class Svc(win32serviceutil.ServiceFramework):
            _svc_name_         = SVC_NAME
            _svc_display_name_ = SVC_DISPLAY
            _svc_description_  = SVC_DESC

            def __init__(self, args):
                win32serviceutil.ServiceFramework.__init__(self, args)
                self._stop = win32event.CreateEvent(None, 0, 0, None)

            def GetAcceptedControls(self):
                return win32service.SERVICE_ACCEPT_STOP | win32service.SERVICE_ACCEPT_SHUTDOWN

            def SvcDoRun(self):
                self.ReportServiceStatus(win32service.SERVICE_START_PENDING)
                _log.info(f"Servico {SVC_NAME} iniciando...")
                flask_thread = threading.Thread(target=start_flask, daemon=False, name="flask")
                flask_thread.start()
                for _ in range(60):
                    time.sleep(0.25)
                    if port_open(HTTP_PORT): break
                self.ReportServiceStatus(win32service.SERVICE_RUNNING)
                _log.info(f"Servico RUNNING em http://0.0.0.0:{HTTP_PORT}")
                win32event.WaitForSingleObject(self._stop, win32event.INFINITE)
                shutdown_flask_server()
                if flask_thread.is_alive():
                    flask_thread.join(timeout=10)

            def SvcStop(self):
                self.ReportServiceStatus(win32service.SERVICE_STOP_PENDING)
                _log.info("Servico recebeu STOP.")
                shutdown_flask_server()
                win32event.SetEvent(self._stop)

            def SvcShutdown(self): self.SvcStop()

        servicemanager.Initialize()
        servicemanager.PrepareToHostSingle(Svc)
        servicemanager.StartServiceCtrlDispatcher()

    except ImportError:
        _log.warning("pywin32 nao disponivel - modo simples.")
        t = threading.Thread(target=start_flask, daemon=False)
        t.start()
        try: t.join()
        except (KeyboardInterrupt, SystemExit): pass

# ════════════════════════════════════════════════════════════
# Modo Manager (duplo clique)
# ════════════════════════════════════════════════════════════
def run_as_manager():
    # ── SINGLE INSTANCE CHECK ────────────────────────────────
    if not acquire_single_instance():
        _log.warning(f"{APP_NAME}: instancia ja ativa. Abrindo navegador na instancia existente.")
        bring_existing_to_front()
        sys.exit(0)

    _log.info("=" * 60)
    _log.info(f"{APP_NAME} Manager")
    _log.info(f"EXE : {EXE_PATH}")
    _log.info(f"Log : {_LOG_FILE}")
    _log.info(f"HTTP: http://localhost:{HTTP_PORT}")
    _log.info("=" * 60)

    flask_thread = threading.Thread(target=start_flask, daemon=True, name="flask")
    flask_thread.start()

    _log.info("Aguardando servidor subir...")
    for _ in range(60):
        time.sleep(0.25)
        if port_open(HTTP_PORT): break
    else:
        _log.error("Servidor nao subiu em 15s.")
        sys.exit(1)

    _log.info("Servidor pronto!")
    try: webbrowser.open(f"http://localhost:{HTTP_PORT}")
    except: pass
    _log.info(f"Acesse: http://localhost:{HTTP_PORT}")

    try:
        while True:
            time.sleep(5)
            if not flask_thread.is_alive():
                _log.warning("Thread Flask encerrada inesperadamente.")
                break
    except (KeyboardInterrupt, SystemExit):
        _log.info("Encerrado pelo usuario.")

# ════════════════════════════════════════════════════════════
# Entry point
# ════════════════════════════════════════════════════════════
if __name__ == "__main__":
    if IS_SERVICE:
        run_as_service()
    else:
        run_as_manager()
