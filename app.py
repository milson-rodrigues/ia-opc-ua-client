"""
OPC UA Client Backend
Entry point: python app.py [--host 0.0.0.0] [--port 5000]
"""

import argparse
import logging
import sys
import os
# ── Configure logging ──────────────────────────────────────────
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
    handlers=[
        logging.StreamHandler(sys.stdout),
    ]
)
log = logging.getLogger("opcua.app")

from flask import Flask, request, send_from_directory

ALLOWED_CORS_ORIGINS = {
    "http://localhost:5000",
    "http://127.0.0.1:5000",
}

# Add parent dir to path so `opcua-backend` package imports work
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from opcua_backend.api.routes import api
from opcua_backend.core.manager import get_manager


def create_app() -> Flask:
    app = Flask(__name__, static_folder="static")
    app.config["JSON_SORT_KEYS"] = False

    # Register REST API blueprint
    app.register_blueprint(api)

    # CORS headers
    @app.after_request
    def cors(resp):
        origin = request.headers.get("Origin")
        if origin in ALLOWED_CORS_ORIGINS:
            resp.headers["Access-Control-Allow-Origin"] = origin
            resp.headers["Access-Control-Allow-Methods"] = "GET,POST,PUT,DELETE,OPTIONS"
            resp.headers["Access-Control-Allow-Headers"] = "Content-Type,Authorization"
            resp.headers["Vary"] = "Origin"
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
    parser.add_argument("--debug",   action="store_true")
    args = parser.parse_args()

    if args.debug:
        logging.getLogger().setLevel(logging.DEBUG)

    log.info(f"OPC UA Backend starting")
    log.info(f"  HTTP  → http://{args.host}:{args.port}")
    log.info(f"  API   → http://{args.host}:{args.port}/api/v1")

    app = create_app()
    app.run(host=args.host, port=args.port, debug=args.debug, use_reloader=False)


if __name__ == "__main__":
    main()
