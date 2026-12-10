#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'EOF'
Usage: ./scripts/publish.sh <rid> [--configuration Release|Debug] [--skip-web-build]

Supported RIDs:
  win-x64 | win-x86 | linux-x64 | linux-arm64 | osx-arm64 | osx-x64
EOF
}

if [[ $# -lt 1 ]]; then
  usage
  exit 1
fi

RID="$1"
shift

case "$RID" in
  win-x64|win-x86|linux-x64|linux-arm64|osx-arm64|osx-x64) ;;
  *)
    echo "Error: Unsupported RID '$RID'." >&2
    usage
    exit 1
    ;;
esac

CONFIGURATION="Release"
SKIP_WEB_BUILD="false"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --configuration|-c)
      if [[ $# -lt 2 ]]; then
        echo "Error: Option '$1' requires a value (Release or Debug)." >&2
        usage
        exit 1
      fi
      case "$2" in
        Release|Debug)
          CONFIGURATION="$2"
          ;;
        *)
          echo "Error: Unsupported configuration '$2'. Expected 'Release' or 'Debug'." >&2
          usage
          exit 1
          ;;
      esac
      shift 2
      ;;
    --skip-web-build)
      SKIP_WEB_BUILD="true"
      shift
      ;;
    --help|-h)
      usage
      exit 0
      ;;
    *)
      echo "Error: Unknown argument '$1'." >&2
      usage
      exit 1
      ;;
  esac
done

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
WEB_DIR="$REPO_ROOT/src/web"
HUB_PROJECT="$REPO_ROOT/src/hub/IaOpcClient.Hub/IaOpcClient.Hub.csproj"
HUB_WWWROOT="$REPO_ROOT/src/hub/IaOpcClient.Hub/wwwroot"
WORKER_PROJECT="$REPO_ROOT/src/worker-classic/IaOpcClient.WorkerClassic/IaOpcClient.WorkerClassic.csproj"
ICON_PATH="$REPO_ROOT/assets/opcua.ico"
OUTPUT_DIR="$REPO_ROOT/publish/$RID"

echo "==> Publishing IA OPC Client ($RID, $CONFIGURATION)"

if [[ "$SKIP_WEB_BUILD" != "true" ]]; then
  if [[ ! -f "$WEB_DIR/package.json" ]]; then
    echo "Error: Frontend package.json not found at $WEB_DIR/package.json" >&2
    exit 1
  fi

  echo "==> Building Web UI in $WEB_DIR"
  (
    cd "$WEB_DIR"
    if [[ -f "package-lock.json" ]]; then
      npm ci
    else
      npm install
    fi
    npm run build
  )

  if [[ ! -d "$WEB_DIR/dist" ]]; then
    echo "Error: Expected Vite build output directory at $WEB_DIR/dist" >&2
    exit 1
  fi

  rm -rf "$HUB_WWWROOT"
  mkdir -p "$HUB_WWWROOT"
  cp -R "$WEB_DIR/dist/." "$HUB_WWWROOT/"
  echo "==> Copied Web UI bundle to $HUB_WWWROOT"
fi

rm -rf "$OUTPUT_DIR"
mkdir -p "$OUTPUT_DIR"

echo "==> Publishing IaOpcClient Hub (self-contained, $RID)"
dotnet publish "$HUB_PROJECT" \
  -c "$CONFIGURATION" \
  -r "$RID" \
  --self-contained true \
  -o "$OUTPUT_DIR"

if [[ -f "$ICON_PATH" ]]; then
  cp "$ICON_PATH" "$OUTPUT_DIR/opcua.ico"
fi

if [[ "$RID" == win-* ]]; then
  WORKERS_OUT="$OUTPUT_DIR/workers"
  mkdir -p "$WORKERS_OUT"
  echo "==> Publishing OpcClassicWorker (self-contained, $RID)"
  dotnet publish "$WORKER_PROJECT" \
    -c "$CONFIGURATION" \
    -r "$RID" \
    --self-contained true \
    -o "$WORKERS_OUT"

  if [[ -f "$WORKERS_OUT/com/opc-regfree.manifest" ]]; then
    mkdir -p "$OUTPUT_DIR/com"
    cp "$WORKERS_OUT/com/opc-regfree.manifest" "$OUTPUT_DIR/com/opc-regfree.manifest"
  fi
fi

echo "==> Portable bundle ready at: $OUTPUT_DIR"
