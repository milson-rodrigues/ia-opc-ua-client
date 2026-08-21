# IA OPC UA Client

IA OPC UA Client is a Python-based OPC UA client designed for browsing OPC UA servers, connecting to industrial endpoints, reading variables, and exposing a simple local web interface for operational monitoring and management.

## Overview

This project provides a lightweight backend for OPC UA communication using the `asyncua` library and a Flask-based API layer. The application can be used to:

- register and manage OPC UA servers;
- connect to OPC UA endpoints;
- browse nodes and namespaces;
- read values from selected nodes;
- monitor connection health and session state;
- expose a local web interface for operational use.

## Architecture

The public repository includes the product-level runtime structure:

- `app.py` — Flask application entry point.
- `launcher.py` — Windows launcher for local execution and service integration.
- `opcua_backend/` — backend logic, API routes, and connection management.
- `wwwroot/` — frontend assets served by the application.
- `tests/` — project-level validation tests.
- `pki/` — local PKI directory structure for OPC UA certificates.

## Requirements

- Python 3.11+
- Windows is the primary target due to the launcher and service features in this codebase.
- Dependencies listed in `requirements.txt`

## Installation

1. Create and activate a virtual environment.
2. Install dependencies:

```bash
python -m pip install -r requirements.txt
```

## Configuration

The project uses local OPC UA certificate material under `pki/own/<profile>/`. This directory is intentionally empty in the public repository and should be generated on each local machine.

Certificate configuration can also be supplied by a local `config.json` file during runtime. Do not commit real certificates, private keys, or environment secrets to the repository.

## Execution

Start the backend locally:

```bash
python app.py --host 0.0.0.0 --port 5000 --ws-port 9765
```

The application exposes:

- HTTP API at `/api/v1`
- frontend at `http://localhost:5000`
- WebSocket service on the configured port

## Testing

The project includes validation tests under `tests/`.

```bash
python -m pytest
```

## Contributing

Contributions are welcome through pull requests, but they are subject to review and approval by the maintainers. See `CONTRIBUTING.md` for the contribution flow and standards.

## Development with AI

This project uses AI-assisted development practices as a support tool, not as a replacement for engineering review. See `AI_DEVELOPMENT.md` for the project policy.

## Support the Project

Support can help with maintenance, testing, documentation, bug fixes, and feature development.

The project may accept funding support through GitHub Sponsors or other maintainers-approved mechanisms when configured. Public funding links must be reviewed and managed by maintainers.

## License

This project is licensed under the MIT License. See `LICENSE` for details.

## Status

Status: active public preparation for open-source release.

## Security

Please read `SECURITY.md` before reporting vulnerabilities or submitting sensitive information.
