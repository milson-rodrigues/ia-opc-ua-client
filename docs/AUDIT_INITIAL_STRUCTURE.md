# Initial Audit Report

## Scope

This report documents the state of the public project folder before the open-source preparation work. Only entries inside the folder `ia-opc-ua-client` were analyzed.

## Summary

The project is a Python application for OPC UA connectivity and a local web interface. It contains product source files, build artifacts, generated runtime files, private engineering materials, and test assets.

## Findings

### Structure

- Root-level application entry points: `app.py`, `launcher.py`, `COMPILAR.bat`, `requirements.txt`
- Runtime package: `opcua_backend/`
- Frontend assets: `wwwroot/`
- Tests: `tests/`
- Local PKI directory: `pki/`
- Build pipeline artifacts: `_build/`, `dist/`, `Logs/`
- Engineering-private knowledge and analysis data: `knowledge/`
- IDE metadata: `.vscode/`
- Local virtual environment: `.venv/`

### Source files

FATO:
- `app.py` is a Flask server entry point.
- `launcher.py` is a Windows launcher and service helper for the desktop/client runtime.
- `opcua_backend/api/routes.py` defines the REST API routes.
- `opcua_backend/core/manager.py` manages OPC UA server connections and lifecycle.
- `wwwroot/index.html` is a frontend asset.
- `tests/shutdown/test_shutdown_t08.py` exists and exercises shutdown behavior.

INFERÊNCIA:
- The public project is a packaged desktop-style OPC UA client with a local backend and web UI.
- The application is designed primarily for Windows execution.

### Configuration and dependencies

FATO:
- `requirements.txt` includes Flask, asyncua, cryptography, PyInstaller, pywin32, and related packages.
- `COMPILAR.bat` contains a build pipeline that downloads a portable Python runtime, installs packages, and compiles a Windows executable.
- `dist/config.json` contains OPC UA certificate metadata.

INFERÊNCIA:
- The project relies on a Windows-specific build and packaging pipeline.
- Some content is generated to support local builds and runtime operation, not necessarily for source distribution.

### Build and generated artifacts

FATO:
- `_build/` contains embedded Python runtime, site-packages, and intermediate build files.
- `dist/` contains the compiled executable and generated config payload.
- `Logs/` contains build logs with environment-specific paths and timestamps.
- `__pycache__/` and package-level `__pycache__` directories exist.

RISCO:
- Build output and logs may reveal environment details, local paths, and operational metadata.
- Generated executable artifacts are not appropriate for an open-source source repository.

### Azure/hidden security-sensitive material

FATO:
- `pki/own/default/` contains certificate files (`*.pem`, `*.der`) that are private runtime artifacts.
- `dist/config.json` defines certificate metadata and likely supports generated local identity configuration.

RISCO:
- Private OPC UA certificate material must never be committed to a public repository.
- Local PKI material can enable identity reuse and may reveal system-identifying information.

### Engineering-private content

FATO:
- `knowledge/` contains audits, analysis, plans, results, and implementation summaries.
- Files under `knowledge/` are internal engineering documentation and not product-facing documentation.

RISCO:
- This content is not suitable for public distribution and must be removed from the release tree.

### Unknown or non-product files

FATO:
- `scripts/` exists but is empty.
- `.vscode/` contains local editor configuration.
- `.venv/` contains a local Python environment.

HIPÓTESE:
- These are environment-specific files and not part of the public source release.

## Decision classification

- FATO: confirmed by direct inspection
- INFERÊNCIA: derived from files and runtime structure
- HIPÓTESE: identified but not confirmed as required public assets
- RISCO: potential security or operational exposure
- RECOMENDAÇÃO: action taken or required

## Recommendations

1. Remove generated build output and logs from the public repository.
2. Remove private engineering knowledge and internal audit documentation from the public tree.
3. Keep only the product source and public project metadata.
4. Preserve the PKI directory structure but leave it empty in the public repo.
5. Add public security and contribution governance files.
6. Create a clean versioned release structure with `VERSION`, `CHANGELOG.md`, and `README.md`.
