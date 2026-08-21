"""
OPC UA Client Backend
Entry point: python app.py [--host 0.0.0.0] [--port 5000] [--ws-port 9765]
"""

import argparse
import logging
import sys
import os
import threading

# ── Configure logging ──────────────────────────────────────────
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
    handlers=[
        logging.StreamHandler(sys.stdout),
    ]
)
log = logging.getLogger("opcua.app")

from flask import Flask, send_from_directory

# Add parent dir to path so `opcua-backend` package imports work
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from opcua_backend.api.routes import api
from opcua_backend.core.manager import get_manager
from opcua_backend.core.websocket_server import WebSocketServer, OpcWsHandler


def create_app(ws_port: int = 9765) -> Flask:
    app = Flask(__name__, static_folder="static")
    app.config["WS_PORT"] = ws_port
    app.config["JSON_SORT_KEYS"] = False

    # Register REST API blueprint
    app.register_blueprint(api)

    # CORS headers
    @app.after_request
    def cors(resp):
        resp.headers["Access-Control-Allow-Origin"]  = "*"
        resp.headers["Access-Control-Allow-Methods"] = "GET,POST,PUT,DELETE,OPTIONS"
        resp.headers["Access-Control-Allow-Headers"] = "Content-Type,Authorization"
        return resp

    @app.route("/", defaults={"path": ""})
    @app.route("/<path:path>")
    def serve_frontend(path):
        static_dir = os.path.join(os.path.dirname(__file__), "static")
        if path and os.path.exists(os.path.join(static_dir, path)):
            return send_from_directory(static_dir, path)
        index = os.path.join(static_dir, "index.html")
        if os.path.exists(index):
            return send_from_directory(static_dir, "index.html")
        return {"msg": "OPC UA Backend running. Frontend not found in /static"}, 200

    return app


def main():
    parser = argparse.ArgumentParser(description="OPC UA Client Backend")
    parser.add_argument("--host",    default="0.0.0.0", help="HTTP host")
    parser.add_argument("--port",    default=5000, type=int, help="HTTP port")
    parser.add_argument("--ws-port", default=9765, type=int, help="WebSocket port")
    parser.add_argument("--debug",   action="store_true")
    args = parser.parse_args()

    if args.debug:
        logging.getLogger().setLevel(logging.DEBUG)

    # Start WebSocket server
    ws_server = WebSocketServer(host=args.host, port=args.ws_port)
    ws_server.start()

    # Wire WebSocket handler to connection manager
    mgr = get_manager()
    ws_handler = OpcWsHandler(ws_server, mgr)

    log.info(f"OPC UA Backend starting")
    log.info(f"  HTTP  → http://{args.host}:{args.port}")
    log.info(f"  WS    → ws://{args.host}:{args.ws_port}")
    log.info(f"  API   → http://{args.host}:{args.port}/api/v1")

    app = create_app(ws_port=args.ws_port)
    app.run(host=args.host, port=args.port, debug=args.debug, use_reloader=False)


if __name__ == "__main__":
    main()
