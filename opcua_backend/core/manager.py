"""
OPC UA Client usando asyncua (opcua-asyncio) - Python 3.8+ / 3.11+.
Biblioteca: pip install asyncua
GitHub: https://github.com/FreeOpcUa/opcua-asyncio
"""

import asyncio
import concurrent.futures
import datetime
import logging
import threading
import time
import uuid
from dataclasses import dataclass
from typing import Dict, List, Optional

log = logging.getLogger("opcua.manager")

# T06: intervalo do heartbeat centralizado (independente do scanRate do Data Viewer).
# 20s é conservador para um cliente industrial: baixo custo de rede/CPU mesmo com
# varios servidores, e ainda detecta sessao morta em tempo util para a UI (status
# poll do frontend roda a cada 2s e refletira a mudanca no proximo ciclo dele).
HEARTBEAT_INTERVAL_SECONDS = 20
CONNECT_TIMEOUT_SECONDS = 10.0
RUN_TIMEOUT_GRACE_SECONDS = 3.0
RECONNECT_INITIAL_DELAY_SECONDS = 5.0
RECONNECT_MAX_DELAY_SECONDS = 60.0
RECONNECT_BACKOFF_MULTIPLIER = 2.0


def _now() -> str:
    """Timestamp ISO 8601 com precisão de segundos para last_seen."""
    return datetime.datetime.now().isoformat(timespec="seconds")


# ══════════════════════════════════════════════════════════════
# SISTEMA DE CERTIFICADO OPC UA — Identidade da Aplicação
#
# O certificado representa a identidade da aplicação/máquina,
# NÃO da sessão. É gerado uma vez e reutilizado em todas as
# conexões enquanto for válido.
# ══════════════════════════════════════════════════════════════

import json
import os
import sys
import socket as _socket
from dataclasses import dataclass, field
from typing import Optional, Tuple


# ── Defaults ─────────────────────────────────────────────────
_APP_DEFAULTS = {
    "appName":            "IaOpcUaClient",
    "organization":       "Milson",
    "organizationalUnit": "IaOpcUaClient",
    "locality":           "Rio de Janeiro",
    "state":              "RJ",
    "country":            "BR",
    "keySize":            2048,
    "validYears":         10,
    "profile":            "default",
}


@dataclass
class OpcUaCertConfig:
    """
    Configuração do certificado OPC UA.
    Carregada de config.json; campos ausentes recebem valor padrão.
    """
    app_name:  str = _APP_DEFAULTS["appName"]
    org:       str = _APP_DEFAULTS["organization"]
    ou:        str = _APP_DEFAULTS["organizationalUnit"]
    locality:  str = _APP_DEFAULTS["locality"]
    state:     str = _APP_DEFAULTS["state"]
    country:   str = _APP_DEFAULTS["country"]
    key_size:  int = _APP_DEFAULTS["keySize"]
    valid_years: int = _APP_DEFAULTS["validYears"]
    profile:    str = _APP_DEFAULTS["profile"]

    @staticmethod
    def load(config_path: Optional[str] = None) -> "OpcUaCertConfig":
        """
        Carrega configuração de config.json.
        Fallback automático para qualquer campo ausente ou arquivo inexistente.
        """
        data: dict = {}

        # Localizar config.json ao lado do EXE (frozen) ou do manager.py
        if config_path is None:
            if getattr(sys, "frozen", False):
                base = os.path.dirname(sys.executable)
            else:
                base = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
            config_path = os.path.join(base, "config.json")

        if os.path.exists(config_path):
            try:
                with open(config_path, "r", encoding="utf-8") as f:
                    raw = json.load(f)
                    data = raw.get("certificate", raw)  # suporta {certificate:{...}} ou {...}
                log.info(f"config.json carregado: {config_path}")
            except Exception as e:
                log.warning(f"Falha ao ler config.json ({config_path}): {e} — usando defaults")
        else:
            log.info(f"config.json não encontrado ({config_path}) — usando defaults")

        d = _APP_DEFAULTS
        return OpcUaCertConfig(
            app_name   = str(data.get("appName",            d["appName"])),
            org        = str(data.get("organization",        d["organization"])),
            ou         = str(data.get("organizationalUnit",  d["organizationalUnit"])),
            locality   = str(data.get("locality",            d["locality"])),
            state      = str(data.get("state",               d["state"])),
            country    = str(data.get("country",             d["country"])),
            key_size   = int(data.get("keySize",             d["keySize"])),
            valid_years= int(data.get("validYears",          d["validYears"])),
            profile    = str(data.get("profile",             d["profile"])),
        )


def _get_hostname() -> str:
    """Hostname curto (sem domínio). Ex: TERBRRJAFDB2"""
    return _socket.gethostname().split(".")[0]


def _get_fqdn() -> str:
    """FQDN completo. Ex: TERBRRJAFDB2.corp.example.com"""
    return _socket.getfqdn()


def _get_app_uri(app_name: Optional[str] = None) -> str:
    """
    ApplicationUri OPC UA dinâmico: urn:<hostname>:<app_name>
    Deve ser idêntico ao URI no SAN do certificado.
    """
    name = app_name or _APP_DEFAULTS["appName"]
    return f"urn:{_get_hostname()}:{name}"


def _cert_pki_dir(profile: str = "default") -> str:
    """
    Retorna o diretório pki/own/<profile>/ ao lado do EXE ou do projeto.
    Perfis isolam certificados entre identidades OPC UA distintas.
    """
    if getattr(sys, "frozen", False):
        base = os.path.dirname(sys.executable)
    else:
        base = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    return os.path.join(base, "pki", "own", profile)


def _cert_filename(app_name: str, key_size: int = 2048) -> str:
    """
    Nome base sem thumbprint. Usado para localizar cert existente.
    Ex: IaOpcUaClient@TERBRRJAFDB2_2048
    """
    return f"{app_name}@{_get_hostname()}_{key_size}"


def _cert_thumbprint(cert_der_path: str) -> str:
    """
    SHA-1 completo do DER (40 chars hex lowercase).
    Ex: fd336d9a31ed63c240d187b4a8873adaaa05a79b
    Retorna '' se o arquivo não for legível.
    """
    try:
        import hashlib
        with open(cert_der_path, "rb") as f:
            return hashlib.sha1(f.read()).hexdigest()  # SHA-1 completo, sem truncar
    except Exception:
        return ""


def _cert_filename_full(app_name: str, key_size: int, cert_der_path: str) -> str:
    """
    Nome final com thumbprint para novos certificados.
    Ex: IaOpcUaClient@TERBRRJAFDB2_2048_sha256_d53752a35363
    ("sha256" refere-se ao algoritmo de assinatura do certificado)
    """
    thumb = _cert_thumbprint(cert_der_path)
    base  = _cert_filename(app_name, key_size)
    if thumb:
        return f"{base}_sha256_{thumb}"
    return base


def _cert_needs_regen(cert_file: str, key_file: str, expected_uri: str) -> Tuple[bool, str]:
    """
    Verifica se o certificado existente é válido para reutilização.

    Retorna (True, motivo) se precisa regenerar, (False, "") se está OK.
    Critérios de invalidação:
      - Arquivo não existe
      - Não é DER legível
      - URI no SAN diferente do esperado
      - Extensões obrigatórias ausentes (SKI, AKI, EKU)
      - EKU não contém clientAuth
      - Certificado expirado ou expira em < 30 dias
    """
    # Arquivo pode ter sido renomeado com thumbprint — buscar por glob
    if not os.path.exists(cert_file) or not os.path.exists(key_file):
        import glob
        base_pattern = cert_file.replace(".der", "*.der")
        matches = sorted(glob.glob(base_pattern))
        if matches:
            # Usar o mais recente (por mtime)
            cert_file = max(matches, key=os.path.getmtime)
            key_file  = cert_file.replace(".der", ".pem")
        else:
            return True, "arquivo não existe"
    if not os.path.exists(key_file):
        return True, "chave privada não existe"

    try:
        from cryptography import x509
        from cryptography.x509.oid import ExtendedKeyUsageOID
        with open(cert_file, "rb") as f:
            cert = x509.load_der_x509_certificate(f.read())

        # 1. Verificar URI no SAN
        try:
            san  = cert.extensions.get_extension_for_class(x509.SubjectAlternativeName)
            uris = san.value.get_values_for_type(x509.UniformResourceIdentifier)
            if expected_uri not in uris:
                return True, f"URI no SAN ({uris}) ≠ esperado ({expected_uri})"
        except x509.ExtensionNotFound:
            return True, "SAN ausente"

        # 2. SKI obrigatório
        try:
            cert.extensions.get_extension_for_class(x509.SubjectKeyIdentifier)
        except x509.ExtensionNotFound:
            return True, "SubjectKeyIdentifier ausente"

        # 3. AKI obrigatório
        try:
            cert.extensions.get_extension_for_class(x509.AuthorityKeyIdentifier)
        except x509.ExtensionNotFound:
            return True, "AuthorityKeyIdentifier ausente"

        # 4. EKU deve conter clientAuth
        try:
            eku = cert.extensions.get_extension_for_class(x509.ExtendedKeyUsage)
            oids = [u.dotted_string for u in eku.value]
            if ExtendedKeyUsageOID.CLIENT_AUTH.dotted_string not in oids:
                return True, "EKU sem clientAuth"
        except x509.ExtensionNotFound:
            return True, "ExtendedKeyUsage ausente"

        # 5. Validade — rejeita se expira em < 30 dias
        now = datetime.datetime.now(datetime.timezone.utc)
        margin = datetime.timedelta(days=30)
        if cert.not_valid_after_utc < now:
            return True, "certificado expirado"
        if cert.not_valid_after_utc - now < margin:
            return True, "certificado expira em < 30 dias"

        return False, ""

    except Exception as e:
        return True, f"erro ao ler certificado: {e}"


def _generate_cert(cert_file: str, key_file: str, app_uri: str,
                   cfg: Optional["OpcUaCertConfig"] = None):
    """
    Gera certificado X.509 self-signed OPC UA universalmente compatível.

    Compatível com: ABB 800xA, Siemens OPC UA, Kepware, UaExpert,
                    Prosys, Matrikon, vNode.

    Perfil (equivalente ao UaExpert / Prosys):
      Subject = CN=<AppName>@<hostname>, OU=<AppName>, O=<org>,
                L=<locality>, ST=<state>, C=<country>
      SAN     = URI:<app_uri>, DNS:<hostname>, DNS:<fqdn>*, DNS:localhost
      KU      = digitalSignature + nonRepudiation + keyEncipherment
                + dataEncipherment                          (critical)
      EKU     = clientAuth + serverAuth                     (non-critical)
      SKI     = hash da chave pública                       (non-critical)
      AKI     = keyid == SKI  (self-signed)                 (non-critical)
      BC      = CA:FALSE                                    (critical)
    """
    from cryptography import x509
    from cryptography.x509.oid import NameOID, ExtendedKeyUsageOID
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import rsa

    if cfg is None:
        cfg = OpcUaCertConfig()

    hostname = _get_hostname()
    fqdn     = _get_fqdn()

    cn = f"{cfg.app_name}@{hostname}"

    # DNS SANs — sem duplicatas, FQDN só se diferente
    dns_names: list = [hostname]
    if fqdn and fqdn != hostname and fqdn not in ("localhost", ""):
        dns_names.append(fqdn)
    if "localhost" not in dns_names:
        dns_names.append("localhost")

    private_key = rsa.generate_private_key(
        public_exponent=65537,
        key_size=cfg.key_size,
    )

    subject = issuer = x509.Name([
        x509.NameAttribute(NameOID.COUNTRY_NAME,             cfg.country),
        x509.NameAttribute(NameOID.STATE_OR_PROVINCE_NAME,   cfg.state),
        x509.NameAttribute(NameOID.LOCALITY_NAME,            cfg.locality),
        x509.NameAttribute(NameOID.ORGANIZATION_NAME,        cfg.org),
        x509.NameAttribute(NameOID.ORGANIZATIONAL_UNIT_NAME, cfg.ou),
        x509.NameAttribute(NameOID.COMMON_NAME,              cn),
    ])

    san_entries: list = [x509.UniformResourceIdentifier(app_uri)]
    for dns in dns_names:
        san_entries.append(x509.DNSName(dns))

    now = datetime.datetime.now(datetime.timezone.utc)
    cert = (
        x509.CertificateBuilder()
        .subject_name(subject)
        .issuer_name(issuer)
        .public_key(private_key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now)
        .not_valid_after(now + datetime.timedelta(days=cfg.valid_years * 365))
        .add_extension(
            x509.SubjectAlternativeName(san_entries),
            critical=False,
        )
        .add_extension(
            x509.BasicConstraints(ca=False, path_length=None),
            critical=True,
        )
        .add_extension(
            x509.KeyUsage(
                digital_signature=True,
                content_commitment=True,   # nonRepudiation — Kepware / Siemens
                key_encipherment=True,
                data_encipherment=True,    # Kepware / Siemens
                key_agreement=False,
                key_cert_sign=False,
                crl_sign=False,
                encipher_only=False,
                decipher_only=False,
            ),
            critical=True,
        )
        .add_extension(
            x509.ExtendedKeyUsage([
                ExtendedKeyUsageOID.CLIENT_AUTH,   # 1.3.6.1.5.5.7.3.2
                ExtendedKeyUsageOID.SERVER_AUTH,   # 1.3.6.1.5.5.7.3.1 — ABB/Matrikon/vNode
            ]),
            critical=False,
        )
        .add_extension(
            x509.SubjectKeyIdentifier.from_public_key(private_key.public_key()),
            critical=False,
        )
        .add_extension(
            x509.AuthorityKeyIdentifier.from_issuer_public_key(private_key.public_key()),
            critical=False,
        )
        .sign(private_key, hashes.SHA256())
    )

    os.makedirs(os.path.dirname(cert_file), exist_ok=True)

    with open(cert_file, "wb") as f:
        f.write(cert.public_bytes(serialization.Encoding.DER))

    with open(key_file, "wb") as f:
        f.write(private_key.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.TraditionalOpenSSL,
            serialization.NoEncryption(),
        ))

    log.info(
        f"Certificado gerado: CN={cn}, URI={app_uri}, "
        f"SAN_DNS={dns_names}, keySize={cfg.key_size}, "
        f"validity={cfg.valid_years}y"
    )


# Singleton: certificado da aplicação — carregado uma vez por processo
_APP_CERT_CACHE: dict = {}  # chave: (config_path, profile)


def ensure_app_cert(config_path: Optional[str] = None, profile: Optional[str] = None) -> Tuple[str, str]:
    """
    Garante que o certificado da aplicação existe e é válido.
    Reutiliza o existente se válido; gera novo somente se necessário.

    Retorna (cert_file, key_file) prontos para uso.

    Critério de reutilização (NÃO gera por conexão):
      - URI no SAN bate com hostname atual
      - SKI, AKI e EKU presentes
      - clientAuth no EKU
      - Certificado não expirado (margem de 30 dias)
    """
    global _APP_CERT_CACHE

    # Singleton por profile: retornar resultado já calculado neste processo
    _cache_key = (config_path, profile or "default")
    cached = _APP_CERT_CACHE.get(_cache_key)
    if cached:
        cert_file, key_file = cached
        if os.path.exists(cert_file) and os.path.exists(key_file):
            return cached

    cfg      = OpcUaCertConfig.load(config_path)
    # Perfil: argumento explícito > config.json > "default"
    resolved_profile = profile or cfg.profile or "default"
    app_uri  = _get_app_uri(cfg.app_name)
    fname    = _cert_filename(cfg.app_name, cfg.key_size)
    pki_dir  = _cert_pki_dir(resolved_profile)
    cert_file = os.path.join(pki_dir, f"{fname}.der")
    key_file  = os.path.join(pki_dir, f"{fname}.pem")

    # Verificar se já existe uma versão com thumbprint (gerado após v9.8.5)
    import glob as _glob
    existing = sorted(_glob.glob(os.path.join(pki_dir, f"{fname}*.der")))
    if existing:
        # Preferir o mais recente com thumbprint
        best = max(existing, key=os.path.getmtime)
        cert_file = best
        key_file  = best.replace(".der", ".pem")

    needs_regen, reason = _cert_needs_regen(cert_file, key_file, app_uri)

    if needs_regen:
        log.info(f"Gerando certificado: {reason} → {cert_file}")
        # Gerar primeiro com nome base (sem thumbprint)
        _generate_cert(cert_file, key_file, app_uri, cfg)
        # Calcular thumbprint e renomear para nome final com thumb
        full_name = _cert_filename_full(cfg.app_name, cfg.key_size, cert_file)
        if full_name != fname:  # só renomeia se thumb calculado com sucesso
            new_cert = os.path.join(pki_dir, f"{full_name}.der")
            new_key  = os.path.join(pki_dir, f"{full_name}.pem")
            try:
                os.rename(cert_file, new_cert)
                os.rename(key_file,  new_key)
                cert_file, key_file = new_cert, new_key
                log.info(f"Certificado renomeado: {os.path.basename(new_cert)}")
            except Exception as e:
                log.warning(f"Não foi possível renomear cert: {e} — usando {cert_file}")
    else:
        log.info(f"Certificado válido reutilizado: {cert_file}")

    _APP_CERT_CACHE[_cache_key] = (cert_file, key_file)
    return (cert_file, key_file)


# ── asyncua ──────────────────────────────────────────────────
try:
    from asyncua import Client, ua
    from asyncua.common.node import Node
    OPCUA_OK = True
except ImportError:
    OPCUA_OK = False
    log.error("asyncua nao instalado! Execute: pip install asyncua")


@dataclass
class ServerConfig:
    server_id:    str
    name:         str
    endpoint_url: str
    username:     Optional[str] = None
    password:     Optional[str] = None
    auto_connect: bool = False
    security_mode: str = "auto"   # auto, None, Basic256Sha256
    cert_profile:  str = "default"  # perfil de certificado OPC UA

    def to_dict(self):
        return {
            "id":           self.server_id,
            "serverId":     self.server_id,
            "name":         self.name,
            "endpointUrl":  self.endpoint_url,
            "username":     self.username,
            "autoConnect":  self.auto_connect,
            "securityMode": self.security_mode,
            "certProfile":  self.cert_profile,
            "connected":    False,
        }


class OpcUaServer:
    def __init__(self, config: ServerConfig):
        self.config     = config
        self._client: Optional[Client] = None
        self._lock      = threading.Lock()
        self.connected  = False
        self.reconnecting = False
        self.manual_disconnect = False
        self.removed = False
        self._connecting = False  # T07: legado, mantém compatibilidade. T07.1: replace por _connect_lock
        self._connect_lock: Optional[asyncio.Lock] = None  # T07.1: asyncio.Lock para sincronizar conexões (criado no loop)
        self._connect_task = None
        self.error      = ""
        self.last_error = ""    # v9.9.7: último erro da sessão OPC
        self.last_seen  = ""    # v9.9.7: timestamp da última operação bem-sucedida

    def to_dict(self) -> Dict:
        d = self.config.to_dict()
        d["connected"]    = self.connected
        d["reconnecting"] = self.reconnecting
        d["lastError"]    = self.last_error   # v9.9.7: para o status endpoint
        d["lastSeen"]     = self.last_seen    # v9.9.7: para o status endpoint
        if self.error:
            d["error"] = self.error
        return d


# OPC UA DataType NodeId → nome legível
_UA_TYPE_MAP = {
    "i=1":   "Boolean",
    "i=2":   "SByte",
    "i=3":   "Byte",
    "i=4":   "Int16",
    "i=5":   "UInt16",
    "i=6":   "Int32",
    "i=7":   "UInt32",
    "i=8":   "Int64",
    "i=9":   "UInt64",
    "i=10":  "Float",
    "i=11":  "Double",
    "i=12":  "String",
    "i=13":  "DateTime",
    "i=14":  "Guid",
    "i=15":  "ByteString",
    "i=16":  "XmlElement",
    "i=17":  "NodeId",
    "i=21":  "DataValue",
    "i=22":  "DiagnosticInfo",
    "i=23":  "Variant",
    "i=24":  "Structure",
    "i=26":  "Number",
    "i=27":  "Integer",
    "i=28":  "UInteger",
    "i=29":  "Enumeration",
    "i=852": "Range",
}

def _map_to_industrial_type(opc_type: str) -> str:
    """Mapeia tipo OPC UA para nomenclatura industrial (IEC 61131-3)."""
    MAP = {
        "Boolean":  "BOOL",
        "SByte":    "SINT",
        "Byte":     "USINT",
        "Int16":    "INT",
        "UInt16":   "UINT",
        "Int32":    "DINT",
        "UInt32":   "UDINT",
        "Int64":    "LINT",
        "UInt64":   "ULINT",
        "Float":    "REAL",
        "Double":   "LREAL",
        "String":   "STRING",
        "DateTime": "DT",
        "Guid":     "GUID",
        "ByteString": "BYTES",
    }
    return MAP.get(opc_type, opc_type)


async def _get_data_type_name(node) -> str:
    """
    Obtém o nome legível do DataType de um nó OPC UA.

    Estratégia (3 camadas para máxima compatibilidade):
    1. read_data_type_as_variant_type() → VariantType.Float.name = 'Float'  (melhor)
    2. read_data_type() → NodeId → extrair índice numérico → _UA_TYPE_MAP
    3. Fallback: string vazia
    """
    # Tentativa 1: VariantType enum (asyncua >= 0.9)
    try:
        vt = await node.read_data_type_as_variant_type()
        if vt is not None:
            name = getattr(vt, 'name', None) or str(vt)
            # Remove prefixo "VariantType." se presente
            if '.' in name:
                name = name.split('.')[-1]
            if name and name not in ('ExtensionObject', 'Null', '0'):
                return name
    except Exception:
        pass

    # Tentativa 2: read_data_type() → NodeId → mapa
    try:
        dt = await node.read_data_type()
        # asyncua pode retornar str de formas diferentes entre versões:
        # "i=10"  ou  "10, NamespaceIndex=0, NodeIdType..."
        # Extrair o índice numérico de qualquer formato
        raw = str(dt)
        idx = _extract_nodeid_index(raw)
        if idx is not None:
            name = _UA_TYPE_MAP.get(f"i={idx}")
            if name:
                return name
    except Exception:
        pass

    return ""


def _extract_nodeid_index(raw: str):
    """
    Extrai o índice numérico de um NodeId em qualquer formato de string.
    Ex: 'i=10'            → 10
        '10, NamespaceIndex=0...' → 10
        'ns=0;i=10'       → 10
    """
    import re as _re
    # Formato 'i=N' ou 'ns=0;i=N'
    m = _re.search(r'(?:^|;)i=(\d+)', raw)
    if m:
        return int(m.group(1))
    # Formato 'N, NamespaceIndex=0' (asyncua 1.1.x)
    m2 = _re.search(r'^(\d+)\s*,', raw.strip())
    if m2:
        return int(m2.group(1))
    # Último recurso: primeiro número isolado
    m3 = _re.match(r'^(\d+)$', raw.strip())
    if m3:
        return int(m3.group(1))
    return None


def _ua_type_name(data_type_node) -> str:
    """
    Versão síncrona para compatibilidade com código existente.
    Usa _extract_nodeid_index para suportar todos os formatos de NodeId.
    """
    try:
        raw = str(data_type_node)
        idx = _extract_nodeid_index(raw)
        if idx is not None:
            name = _UA_TYPE_MAP.get(f"i={idx}")
            if name:
                return name
        return ""
    except:
        return ""


class ConnectionManager:
    def __init__(self):
        self._servers: Dict[str, OpcUaServer] = {}
        self._loop: Optional[asyncio.AbstractEventLoop] = None
        self._thread: Optional[threading.Thread] = None
        self._heartbeat_future = None  # T06: concurrent.futures.Future da task central de heartbeat
        self._reconnect_tasks: Dict[str, asyncio.Task] = {}
        self._active_futures = set()
        self._active_futures_condition = threading.Condition()
        self._shutdown_in_progress = False  # T08: Flag para coordenar shutdown
        self._shutdown_lock = threading.Lock()  # T08: Sincroniza acesso ao flag
        self._start_loop()

    # ── Event loop em thread separada ────────────────────────
    def _start_loop(self):
        """Inicia um event loop asyncio dedicado em background."""
        self._loop = asyncio.new_event_loop()
        self._thread = threading.Thread(
            target=self._run_loop, daemon=True, name="opcua-loop")
        self._thread.start()
        # T06: agenda a task central de heartbeat no mesmo loop (sem nova thread).
        self._heartbeat_future = asyncio.run_coroutine_threadsafe(
            self._heartbeat_loop(), self._loop)

    def _run_loop(self):
        asyncio.set_event_loop(self._loop)
        self._loop.run_forever()

    def _run(self, coro):
        """Executa uma coroutine no loop e aguarda o resultado (bloqueante).
        
        T08: Verifica se shutdown está em andamento.
        Se sim, nega execução de nova coroutine.
        Garante que coroutine não é órfã (não é agendada se shutdown ativo).
        """
        with self._shutdown_lock:
            if self._shutdown_in_progress:
                # Close coroutine properly to prevent "was never awaited" warning
                coro.close()
                raise RuntimeError("Shutdown in progress: new operations not allowed")
            
            # Verifica se loop ainda está rodando
            if self._loop is None or self._loop.is_closed():
                coro.close()
                raise RuntimeError("Event loop is closed")
        
        future = asyncio.run_coroutine_threadsafe(coro, self._loop)
        with self._active_futures_condition:
            self._active_futures.add(future)
        try:
            return future.result(timeout=CONNECT_TIMEOUT_SECONDS + RUN_TIMEOUT_GRACE_SECONDS)
        except concurrent.futures.CancelledError:
            with self._shutdown_lock:
                if self._shutdown_in_progress:
                    return None
            raise
        except concurrent.futures.TimeoutError as exc:
            # Cancelar no loop evita deixar a operação de conexão e o lock pendentes.
            future.cancel()
            try:
                future.result(timeout=RUN_TIMEOUT_GRACE_SECONDS)
            except (concurrent.futures.CancelledError, concurrent.futures.TimeoutError):
                pass
            raise TimeoutError("OPC UA connection timed out") from exc
        finally:
            with self._active_futures_condition:
                self._active_futures.discard(future)
                self._active_futures_condition.notify_all()

    def _cancel_active_futures(self):
        """Cancela e aguarda Futures de operações externas antes do fechamento."""
        with self._active_futures_condition:
            futures = list(self._active_futures)

        if not futures:
            log.info("Shutdown: nenhum Future operacional pendente")
            return

        log.info(f"Shutdown: cancelando {len(futures)} Future(s) operacional(is)")
        for future in futures:
            if not future.done():
                future.cancel()

        deadline = time.monotonic() + 5.0
        with self._active_futures_condition:
            while self._active_futures:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    break
                self._active_futures_condition.wait(timeout=remaining)

        with self._active_futures_condition:
            pending = len(self._active_futures)
        if pending:
            log.warning(f"Shutdown: {pending} Future(s) operacional(is) não terminaram em 5s")
        else:
            log.info("Shutdown: Futures operacionais cancelados")

    # ── Heartbeat (T06) — task central única, sem thread/loop novos ──
    async def _heartbeat_loop(self):
        """Task centralizada única: a cada HEARTBEAT_INTERVAL_SECONDS, verifica
        todos os servidores atualmente conectados de forma concorrente
        (asyncio.gather). Reconstroi a lista a cada ciclo a partir de
        self._servers, entao servidores removidos/desconectados nunca ficam
        referenciados indefinidamente. Uma falha isolada de heartbeat nao
        encerra a task global (return_exceptions=True + log)."""
        log.info(f"Heartbeat: task iniciada (intervalo={HEARTBEAT_INTERVAL_SECONDS}s)")
        try:
            while True:
                await asyncio.sleep(HEARTBEAT_INTERVAL_SECONDS)
                servers = [s for s in list(self._servers.values()) if s.connected]
                if not servers:
                    continue
                results = await asyncio.gather(
                    *(self._check_heartbeat(s) for s in servers),
                    return_exceptions=True,
                )
                for s, r in zip(servers, results):
                    if isinstance(r, BaseException):
                        log.error(f"[SRV:{s.config.name}] Heartbeat loop error: {r}")
        except asyncio.CancelledError:
            log.info("Heartbeat: task cancelada")
            raise

    async def _disconnect_all(self):
        """T08: Desconecta todos os servidores de forma paralela e segura.
        
        Executa no event loop, garantindo serialização contra connect/disconnect.
        Captura snapshot de servidores para evitar modificações durante iteração.
        Falha de um servidor não impede desconexão de outros (return_exceptions=True).
        Timeout total de 10s para todas as desconexões.
        """
        # Snapshot para evitar race se servidor for removido durante disconnect
        servers = list(self._servers.values())
        
        if not servers:
            log.info("Shutdown: nenhum servidor para desconectar")
            return
        
        log.info(f"Shutdown: desconectando {len(servers)} servidor(es)")
        
        # Seleciona recursos que ainda precisam de cleanup, mesmo que o
        # shutdown já tenha marcado o estado lógico como desconectado.
        disconnect_servers = [s for s in servers if s.connected or s._client]
        tasks = [self._async_disconnect(srv) for srv in disconnect_servers]
        
        if not tasks:
            log.info("Shutdown: nenhum servidor conectado")
            return
        
        # Executa desconexões em paralelo com timeout
        try:
            results = await asyncio.wait_for(
                asyncio.gather(*tasks, return_exceptions=True),
                timeout=10.0
            )
            # Log de resultados
            for srv, result in zip(disconnect_servers, results):
                if isinstance(result, BaseException):
                    log.warning(f"[SRV:{srv.config.name}] Disconnect error during shutdown: {result}")
                else:
                    log.info(f"[SRV:{srv.config.name}] Disconnected during shutdown")
        except asyncio.TimeoutError:
            log.error("Shutdown: timeout ao desconectar servidores (10s)")
            # Continua mesmo com timeout — força fechamento do loop
        except Exception as e:
            log.error(f"Shutdown: erro ao desconectar: {e}")

    def shutdown(self):
        """T08: Executa shutdown coordenado e completo.
        
        Sequência:
        1. Define flag _shutdown_in_progress (bloqueia novas operações)
        2. Cancela heartbeat e aguarda finalização
        3. Desconecta todos os servidores (paralelo)
        4. Cancela tasks pendentes
        5. Para event loop
        6. Aguarda thread opcua-loop
        7. Fecha event loop
        
        Idempotente: chamadas repetidas não causam erro.
        Thread-safe: usa _shutdown_lock para sincronizar.
        """
        with self._shutdown_lock:
            if self._shutdown_in_progress:
                log.info("Shutdown: já em progresso")
                return
            self._shutdown_in_progress = True

        for srv in self._servers.values():
            srv.manual_disconnect = True
            srv.reconnecting = False
            srv.removed = True
            srv.connected = False

        for server_id in list(self._reconnect_tasks.keys()):
            self._cancel_reconnect_task(server_id)

        # Futures aguardados por threads externas precisam terminar antes do loop.
        self._cancel_active_futures()
        
        log.info("=" * 60)
        log.info("Shutdown ordenado iniciado")
        log.info("=" * 60)
        
        # Passo 2: Cancelar heartbeat
        self._cancel_heartbeat()
        
        # Passo 3: Desconectar todos os servidores
        self._disconnect_all_sync()
        
        # Passo 4: Cancelar tasks pendentes
        self._cancel_pending_tasks()
        
        # Passo 5: Parar event loop
        self._stop_loop_sync()
        
        # Passo 6: Aguardar thread
        self._join_thread()
        
        # Passo 7: Fechar loop
        self._close_loop()
        
        log.info("=" * 60)
        log.info("Shutdown ordenado concluído")
        log.info("=" * 60)

    def _cancel_heartbeat(self):
        """T08: Cancela a task de heartbeat e aguarda finalização."""
        if self._heartbeat_future is None:
            log.info("Shutdown: heartbeat não inicializado")
            return
        
        if self._heartbeat_future.cancelled():
            log.info("Shutdown: heartbeat já cancelado")
            return
        
        log.info("Shutdown: cancelando heartbeat")
        self._heartbeat_future.cancel()
        
        # Aguarda finalização do heartbeat com timeout
        try:
            self._heartbeat_future.result(timeout=5.0)
        except asyncio.CancelledError:
            log.info("Shutdown: heartbeat cancelado com sucesso")
        except concurrent.futures.CancelledError:
            log.info("Shutdown: heartbeat cancelado (Future)")
        except concurrent.futures.TimeoutError:
            log.warning("Shutdown: timeout ao cancelar heartbeat (5s)")
        except Exception as e:
            log.warning(f"Shutdown: erro ao cancelar heartbeat: {e}")

    def _disconnect_all_sync(self):
        """T08: Enfileira _disconnect_all() no event loop e aguarda."""
        if not self._loop or self._loop.is_closed():
            log.warning("Shutdown: event loop não disponível para disconnect")
            return
        
        try:
            future = asyncio.run_coroutine_threadsafe(
                self._disconnect_all(), self._loop
            )
            future.result(timeout=15.0)  # Um pouco mais que _disconnect_all (10s)
        except concurrent.futures.TimeoutError:
            log.error("Shutdown: timeout ao desconectar servidores (15s)")
        except Exception as e:
            log.error(f"Shutdown: erro ao desconectar: {e}")

    def _cancel_pending_tasks(self):
        """T08: Cancela tasks pendentes no event loop.
        
        Identifica tasks que NÃO são o heartbeat ou cleanup interno.
        Cancela tarefas de usuario (connect, read, browse, etc).
        """
        if not self._loop or self._loop.is_closed():
            log.info("Shutdown: event loop fechado, nada a cancelar")
            return
        
        # Tenta obter todas as tasks — pode falhar se loop não está rodando
        try:
            # get_running_loop() não vai funcionar pois estamos fora do loop
            # Usamos all_tasks_safe approach
            all_tasks = set(asyncio.all_tasks(self._loop))
        except RuntimeError:
            log.info("Shutdown: nenhuma task running no loop")
            return
        
        if not all_tasks:
            log.info("Shutdown: nenhuma task pendente")
            return
        
        # NÃO cancela heartbeat (já foi cancelado)
        # NÃO cancela a própria task de shutdown se houver
        tasks_to_cancel = []
        for task in all_tasks:
            # Skip heartbeat (já cancelada)
            if task is self._heartbeat_future:
                continue
            # Skip tasks com nome internal
            name = getattr(task, 'get_name', lambda: 'unknown')()
            if 'shutdown' in name.lower():
                continue
            tasks_to_cancel.append(task)
        
        if not tasks_to_cancel:
            log.info("Shutdown: nenhuma task para cancelar")
            return
        
        log.info(f"Shutdown: cancelando {len(tasks_to_cancel)} task(s) pendente(s)")
        for task in tasks_to_cancel:
            task.cancel()
        
        # Aguarda cancelamento ser processado
        try:
            future = asyncio.run_coroutine_threadsafe(
                asyncio.gather(*tasks_to_cancel, return_exceptions=True),
                self._loop
            )
            future.result(timeout=5.0)
            log.info("Shutdown: tasks canceladas")
        except concurrent.futures.TimeoutError:
            log.warning("Shutdown: timeout ao cancelar tasks (5s)")
        except Exception as e:
            log.debug(f"Shutdown: tasks cancel result: {e}")

    def _stop_loop_sync(self):
        """T08: Para o event loop de forma thread-safe."""
        if not self._loop or self._loop.is_closed():
            log.info("Shutdown: event loop já está fechado")
            return
        
        if not self._loop.is_running():
            log.info("Shutdown: event loop não está rodando")
            return
        
        log.info("Shutdown: parando event loop")
        
        # Thread-safe: schedule stop no próprio loop
        self._loop.call_soon_threadsafe(self._loop.stop)
        
        # Aguarda o loop parar (com pequeno timeout)
        import time
        max_wait = 5.0  # segundos
        waited = 0.0
        step = 0.1
        
        while self._loop.is_running() and waited < max_wait:
            time.sleep(step)
            waited += step
        
        if self._loop.is_running():
            log.warning("Shutdown: event loop não parou em 5s")
        else:
            log.info("Shutdown: event loop parado")

    def _join_thread(self):
        """T08: Aguarda thread opcua-loop terminar."""
        if self._thread is None:
            log.info("Shutdown: thread opcua-loop não foi criada")
            return
        
        if not self._thread.is_alive():
            log.info("Shutdown: thread opcua-loop já terminou")
            return
        
        log.info("Shutdown: aguardando thread opcua-loop")
        timeout = 5.0
        self._thread.join(timeout=timeout)
        
        if self._thread.is_alive():
            log.error(f"Shutdown: thread opcua-loop não terminou em {timeout}s (daemon)")
            # Daemon thread será morta pelo Python, mas registramos erro
        else:
            log.info("Shutdown: thread opcua-loop terminada")

    def _close_loop(self):
        """T08: Fecha o event loop."""
        if self._loop is None:
            log.info("Shutdown: event loop não foi inicializado")
            return
        
        if self._loop.is_closed():
            log.info("Shutdown: event loop já está fechado")
            return
        
        if self._loop.is_running():
            log.error("Shutdown: tentativa de fechar loop que ainda está rodando!")
            return
        
        log.info("Shutdown: fechando event loop")
        try:
            self._loop.close()
            log.info("Shutdown: event loop fechado")
        except Exception as e:
            log.error(f"Shutdown: erro ao fechar loop: {e}")

    # ── CRUD ─────────────────────────────────────────────────

    def add_server(self, config: ServerConfig) -> OpcUaServer:
        srv = OpcUaServer(config)
        self._servers[config.server_id] = srv
        log.info(f"SERVER_ADDED id={config.server_id} name={config.name} endpoint={config.endpoint_url}")
        log.info(f"Server added: {config.name} ({config.endpoint_url})")
        if config.auto_connect:
            threading.Thread(target=self._connect_safe,
                             args=(config.server_id,), daemon=True).start()
        return srv

    def remove_server(self, server_id: str):
        srv = self._servers.get(server_id)
        if srv:
            srv.removed = True
            srv.manual_disconnect = True
            srv.reconnecting = False
            self._cancel_reconnect_task(server_id)
            log.info(f"SERVER_STOPPING id={server_id}")
            try:
                self._run(self._async_remove_server(srv))
            except Exception as e:
                log.warning(f"Remove server cleanup failed [{server_id}]: {e}")
            finally:
                self._servers.pop(server_id, None)
            log.info(f"SERVER_STOPPED id={server_id}")
            log.info(f"SERVER_REMOVED id={server_id}")
        log.info(f"Server removed: {server_id}")

    async def _async_remove_server(self, srv: OpcUaServer):
        connect_task = srv._connect_task
        current_task = asyncio.current_task()
        if connect_task and connect_task is not current_task and not connect_task.done():
            connect_task.cancel()
            await asyncio.gather(connect_task, return_exceptions=True)

        if srv._client or srv.connected:
            await self._async_disconnect(srv)
        else:
            srv.connected = False
            srv._client = None

    def update_server(self, server_id: str, data: dict) -> dict:
        """T07: Wrapper que roteia atualização através do event loop.
        Impede race condition entre Flask thread e _async_connect lendo config."""
        return self._run(self._async_update_server(server_id, data))

    async def _async_update_server(self, server_id: str, data: dict) -> dict:
        """T07: Atualiza configuração de servidor de forma thread-safe através do event loop.
        Impede que update_server (Flask thread) mute config enquanto _async_connect lê."""
        srv = self._servers.get(server_id)
        if not srv:
            raise Exception("Server not found")
        
        cfg = srv.config
        # Atualiza apenas os campos que podem ser alterados
        cfg.name          = data.get("name", cfg.name)
        cfg.endpoint_url  = data.get("endpointUrl", cfg.endpoint_url)
        cfg.username      = data.get("username") or None
        cfg.password      = data.get("password") or None
        cfg.auto_connect  = bool(data.get("autoConnect", cfg.auto_connect))
        cfg.security_mode = data.get("securityMode", cfg.security_mode)
        cfg.cert_profile  = data.get("certProfile", cfg.cert_profile)
        
        log.info(f"Server updated: {cfg.server_id}")
        return srv.to_dict()

    def _create_reconnect_task(self, srv: "OpcUaServer"):
        server_id = srv.config.server_id
        existing = self._reconnect_tasks.get(server_id)
        if existing is not None:
            if callable(getattr(existing, "done", None)) and not existing.done():
                return None
            self._reconnect_tasks.pop(server_id, None)

        if self._loop is None or self._loop.is_closed():
            return None
        task = self._loop.create_task(self._reconnect_loop(srv))
        self._reconnect_tasks[server_id] = task
        return task

    def _cancel_reconnect_task(self, server_id: str):
        task = self._reconnect_tasks.get(server_id)
        if task is None:
            return
        if callable(getattr(task, "done", None)) and not task.done():
            task.cancel()
        self._reconnect_tasks.pop(server_id, None)

    def _begin_reconnect_if_needed(self, srv: "OpcUaServer"):
        if self._shutdown_in_progress or srv.removed or srv.manual_disconnect:
            return
        if srv.reconnecting:
            return
        if self._reconnect_tasks.get(srv.config.server_id) is not None:
            return
        srv.reconnecting = True
        srv.connected = False
        self._create_reconnect_task(srv)
        log.warning(f"[SRV:{srv.config.name}] SERVER_RECONNECTING id={srv.config.server_id}")

    async def _reconnect_loop(self, srv: "OpcUaServer"):
        delay = RECONNECT_INITIAL_DELAY_SECONDS
        attempt = 0
        try:
            while True:
                if self._shutdown_in_progress or srv.removed or srv.manual_disconnect:
                    log.info(f"[SRV:{srv.config.name}] Reconnect cancelled by shutdown/remove/manual disconnect")
                    break
                if srv.connected:
                    break
                attempt += 1
                log.warning(f"[SRV:{srv.config.name}] SERVER_RECONNECT_ATTEMPT #{attempt} waiting={delay:.0f}s")
                try:
                    await asyncio.sleep(delay)
                except asyncio.CancelledError:
                    log.info(f"[SRV:{srv.config.name}] Reconnect task cancelled")
                    raise
                if self._shutdown_in_progress or srv.removed or srv.manual_disconnect:
                    break
                try:
                    await self._async_check_and_connect(srv)
                except Exception as exc:
                    log.error(f"[SRV:{srv.config.name}] SERVER_RECONNECT_FAILED attempt #{attempt}: {exc}")
                if srv.connected:
                    log.info(f"[SRV:{srv.config.name}] SERVER_RECONNECTED after {attempt} attempt(s)")
                    break
                delay = min(delay * RECONNECT_BACKOFF_MULTIPLIER, RECONNECT_MAX_DELAY_SECONDS)
        except asyncio.CancelledError:
            log.info(f"[SRV:{srv.config.name}] Reconnect loop cancelled")
            raise
        finally:
            self._reconnect_tasks.pop(srv.config.server_id, None)
            srv.reconnecting = False

    async def _check_heartbeat(self, srv: "OpcUaServer") -> bool:
        """F2: Lê ServerState (i=2258) para verificar sessão ativa.
        Retorna True se servidor responde, False se sessão morta.
        T06: captura _client localmente e revalida (srv._client is client) antes
        de escrever qualquer estado — evita que um disconnect()/connect() manual
        concorrente, que troque srv._client durante o await, seja sobrescrito
        pelo resultado (obsoleto) desta checagem."""
        client = srv._client
        if not client or not srv.connected:
            return False
        try:
            node = client.get_node("i=2258")  # ServerState (0=Running)
            await node.read_value()
            if srv._client is not client:
                return False  # _client trocado durante o await — resultado obsoleto
            srv.last_seen = _now()  # timestamp de heartbeat confirmado
            log.debug(f"[SRV:{srv.config.name}] Heartbeat OK")
            return True
        except Exception as e:
            if srv._client is not client:
                return False  # _client ja trocado/desconectado — nao sobrescrever estado novo
            err_str = str(e) or repr(e)
            srv.connected = False
            srv._client = None
            srv.manual_disconnect = False
            srv.last_error = err_str
            log.warning(f"[SRV:{srv.config.name}] Heartbeat failed: {err_str}")
            self._begin_reconnect_if_needed(srv)
            return False

    def get_status(self) -> List[Dict]:
        """Retorna estado real das sessões OPC UA.
        Fonte de verdade: srv.connected (atualizado por connect/disconnect/_async_read).
        Timeout automático removido — heartbeat via _check_heartbeat() é o mecanismo correto."""
        return [
            {
                "id":          srv.config.server_id,
                "connected":   srv.connected,
                "reconnecting": srv.reconnecting,
                "lastError":   srv.last_error,
                "lastSeen":    srv.last_seen,
            }
            for srv in self._servers.values()
        ]

    def list_servers(self) -> List[Dict]:
        return [s.to_dict() for s in self._servers.values()]

    def get_server(self, server_id: str) -> Optional[OpcUaServer]:
        return self._servers.get(server_id)

    # ── Connect / Disconnect ─────────────────────────────────

    def connect(self, server_id: str):
        """Conecta a um servidor OPC UA.
        
        T07.1: Usa asyncio.Lock no event loop para evitar race condition de múltiplos connect().
        O padrão check-then-act agora é ATÔMICO do ponto de vista do Flask thread:
        - Fast path: se já conectado, retorna imediatamente
        - Slow path: delega à coroutine que adquire lock atomicamente
        """
        srv = self._get_or_raise(server_id)
        srv.manual_disconnect = False
        srv.removed = False
        self._cancel_reconnect_task(server_id)
        srv.reconnecting = False

        if srv.connected:
            return

        self._run(self._async_check_and_connect(srv))

    def disconnect(self, server_id: str):
        srv = self._get_or_raise(server_id)
        srv.manual_disconnect = True
        srv.reconnecting = False
        self._cancel_reconnect_task(server_id)
        if not srv.connected:
            return
        self._run(self._async_disconnect(srv))

    def _connect_safe(self, server_id: str):
        try:
            self.connect(server_id)
        except Exception as e:
            log.warning(f"Auto-connect failed [{server_id}]: {e}")

    async def _async_check_and_connect(self, srv: OpcUaServer):
        """Verifica se conectado e conecta, de forma atômica no event loop.
        
        T07.1: Usa asyncio.Lock para impedir múltiplas conexões simultâneas.
        A sequência é executada dentro do event loop, garantindo atomicidade:
        1. Cria lock se não existe (primeira conexão)
        2. Adquire lock exclusivamente
        3. Verifica novamente se já conectado (outro coroutine fez)
        4. Se não conectado, procede com _async_connect
        
        Isso elimina a race condition original.
        """
        # Lazy initialization da lock no event loop
        # (seguro porque executado no loop)
        if srv._connect_lock is None:
            srv._connect_lock = asyncio.Lock()
        
        acquired = False
        srv._connect_task = asyncio.current_task()
        try:
            await asyncio.wait_for(
                srv._connect_lock.acquire(),
                timeout=CONNECT_TIMEOUT_SECONDS,
            )
            acquired = True

            # Double-check: outro coroutine pode ter conectado enquanto aguardávamos o lock
            if srv.connected:
                return

            # Agora somos o ÚNICO a conectar este servidor.
            await self._async_connect(srv)
        finally:
            if acquired:
                srv._connect_lock.release()
            srv._connect_task = None

    async def _async_connect(self, srv: OpcUaServer):
        # T07: captura config uma única vez para evitar leitura inconsistente (R2)
        cfg = ServerConfig(
            server_id=srv.config.server_id,
            name=srv.config.name,
            endpoint_url=srv.config.endpoint_url,
            username=srv.config.username,
            password=srv.config.password,
            auto_connect=srv.config.auto_connect,
            security_mode=srv.config.security_mode,
            cert_profile=srv.config.cert_profile,
        )
        log.info(f"SERVER_CONNECTING id={cfg.server_id} endpoint={cfg.endpoint_url}")
        log.info(f"Connecting: {cfg.name} ({cfg.endpoint_url})")
        client = None
        try:
            import os
            from asyncua.crypto.uacrypto import load_certificate, load_private_key

            # Certificado da aplicação — reutiliza existente se válido
            # NÃO gera novo por conexão (identidade da aplicação, não da sessão)
            cert_file, key_file = ensure_app_cert(profile=cfg.cert_profile)
            app_uri = _get_app_uri()

            use_security = cfg.security_mode if cfg.security_mode else "auto"

            if use_security in ("auto", "None", "none"):
                # Tentativa sem segurança
                try:
                    log.info("Tentando conexao sem seguranca (None)...")
                    client = Client(
                        url=cfg.endpoint_url,
                        timeout=CONNECT_TIMEOUT_SECONDS,
                    )
                    if cfg.username:
                        client.set_user(cfg.username)
                        client.set_password(cfg.password or "")
                    await client.connect()
                    srv._client  = client
                    srv.connected  = True
                    srv.error      = ""
                    srv.last_seen  = _now()  # timestamp de conexão
                    srv.last_error = ""  # limpar ao conectar
                    log.info(f"SERVER_CONNECTED id={cfg.server_id}")
                    log.info(f"Conectado (None security): {cfg.name}")
                    return
                except Exception as e1:
                    if use_security != "auto":
                        raise
                    log.info(f"None security falhou: {e1}, tentando Basic256Sha256...")

            # Basic256Sha256 + SignAndEncrypt
            log.info("Tentando Basic256Sha256 + SignAndEncrypt...")
            client = Client(
                url=cfg.endpoint_url,
                timeout=CONNECT_TIMEOUT_SECONDS,
            )
            client.application_uri = app_uri   # dinâmico: urn:<hostname>:IaOpcUaClient
            if cfg.username:
                client.set_user(cfg.username)
                client.set_password(cfg.password or "")
            # set_security_string é a API recomendada: "Policy,Mode,cert,key"
            await client.set_security_string(
                f"Basic256Sha256,SignAndEncrypt,{cert_file},{key_file}"
            )
            await client.connect()
            srv._client  = client
            srv.connected = True
            srv.error    = ""
            log.info(f"SERVER_CONNECTED id={cfg.server_id}")
            log.info(f"Conectado (Basic256Sha256): {cfg.name}")

        except __import__("asyncio").CancelledError as e:
            # F5: CancelledError herda BaseException — capturar antes de Exception
            # Pode mascarar BadSecurityChecksFailed como contexto/causa
            _ctx = e.__context__ or e.__cause__
            _msg = (str(_ctx) or repr(_ctx)) if _ctx else "Operation cancelled"
            srv.connected  = False
            if client is not None:
                try:
                    client.disconnect_socket()
                except Exception:
                    pass
            srv._client = None
            srv.error      = _msg
            srv.last_error = _msg
            log.error(f"[SRV:{cfg.name}] Connection cancelled: {_msg}")
            raise
        except Exception as e:
            srv.connected  = False
            if client is not None:
                try:
                    client.disconnect_socket()
                except Exception:
                    pass
            srv._client = None
            # v9.9.7: desempacotar __cause__ para revelar erro real
            _msg = str(e) or repr(e)
            if e.__cause__ and (not _msg or 'timeout' in _msg.lower()):
                _msg = str(e.__cause__) or repr(e.__cause__) or _msg
            srv.error      = _msg
            srv.last_error = _msg
            log.error(f"[SRV:{cfg.name}] Connection failed: {_msg}")
            raise Exception(_msg)

    async def _async_disconnect(self, srv: OpcUaServer):
        if srv._client:
            try:
                await srv._client.disconnect()
            except:
                pass
            srv._client   = None
        srv.connected = False
        # T07.1: _connecting não é mais usado, lock cuida da sincronização
        log.info(f"Disconnected: {srv.config.server_id}")

    # ── Discover ─────────────────────────────────────────────

    def discover_servers(self, discovery_url: str) -> List[Dict]:
        return self._run(self._async_discover(discovery_url))

    async def _async_discover(self, url: str) -> List[Dict]:
        log.info(f"Discovery: {url}")
        client = Client(url=url)
        try:
            endpoints = await client.connect_and_get_server_endpoints()
            result = []
            for ep in endpoints:
                result.append({
                    "endpointUrl":       ep.EndpointUrl,
                    "applicationName":   ep.Server.ApplicationName.Text,
                    "securityMode":      str(ep.SecurityMode),
                    "securityPolicyUri": ep.SecurityPolicyUri,
                })
            log.info(f"Discovery: {len(result)} endpoint(s) em {url}")
            return result
        finally:
            try:
                await client.disconnect()
            except:
                pass

    # ── Browse ────────────────────────────────────────────────

    def browse(self, server_id: str, node_id: Optional[str] = None) -> List[Dict]:
        srv = self._get_connected(server_id)
        return self._run(self._async_browse(srv, node_id))

    async def _async_browse(self, srv: OpcUaServer, node_id: Optional[str]) -> List[Dict]:
        client = srv._client
        if node_id:
            node = client.get_node(node_id)
        else:
            node = client.get_objects_node()

        children = await node.get_children()
        result = []
        for child in children:
            try:
                display = await child.read_display_name()
                cls     = await child.read_node_class()
                # Ler dataType apenas para variáveis (evita erro em Objects/Methods)
                data_type_str = ""
                try:
                    # Robusto: aceita int (2) ou enum NodeClass.Variable
                    nc_val = int(cls) if hasattr(cls, '__int__') else 0
                    if nc_val == 2:  # 2 = Variable em OPC UA
                        # v5.2.2: usar _get_data_type_name (async, 3 camadas)
                        data_type_str = await _get_data_type_name(child)
                except:
                    pass
                opc_type = data_type_str  # já é "Float", "Boolean", etc
                result.append({
                    "nodeId":          child.nodeid.to_string(),
                    "displayName":     display.Text,
                    "nodeClass":       str(cls),
                    "dataType":        opc_type,        # mantido por compatibilidade
                    "opcType":         opc_type,        # OPC UA type (Float, Boolean...)
                    "industrialType":  _map_to_industrial_type(opc_type),  # REAL, BOOL...
                    "hasChildren":     True,
                })
            except Exception as e:
                result.append({
                    "nodeId":      child.nodeid.to_string(),
                    "displayName": child.nodeid.to_string(),
                    "nodeClass":   "Unknown",
                    "hasChildren": True,
                })
        return result

    # ── Read nó único com atributos ──────────────────────────

    def read_node(self, server_id: str, node_id: str) -> Dict:
        srv = self._get_connected(server_id)
        return self._run(self._async_read_node(srv, node_id))

    async def _async_read_node(self, srv: OpcUaServer, node_id: str) -> Dict:
        client = srv._client
        node = client.get_node(node_id)
        result = {"nodeId": node_id}
        try:
            result["displayName"] = (await node.read_display_name()).Text
        except: result["displayName"] = node_id
        try:
            result["nodeClass"] = str(await node.read_node_class())
        except: result["nodeClass"] = "Unknown"
        try:
            val = await node.read_value()
            result["value"] = str(val)
            result["rawValue"] = val
        except: result["value"] = None
        try:
            # v5.2.3: retornar opcType e industrialType
            opc_type = await _get_data_type_name(node)
            result["dataType"]        = opc_type   # compatibilidade
            result["opcType"]         = opc_type
            result["industrialType"]  = _map_to_industrial_type(opc_type)
        except:
            result["dataType"]       = ""
            result["opcType"]        = ""
            result["industrialType"] = ""
        try:
            result["description"] = (await node.read_description()).Text or ""
        except: result["description"] = ""
        return result

    # ── Export CSV ────────────────────────────────────────────

    def export_nodes(self, server_id: str, start_node_id: Optional[str] = None) -> List[Dict]:
        srv = self._get_connected(server_id)
        return self._run(self._async_export(srv, start_node_id))

    async def _async_export(self, srv: OpcUaServer, start_node_id: Optional[str]) -> List[Dict]:
        client = srv._client
        if start_node_id:
            root = client.get_node(start_node_id)
        else:
            root = client.get_objects_node()
        rows = []
        await self._export_recursive(root, rows, path="Objects", depth=0)
        return rows

    async def _export_recursive(self, node, rows: List[Dict], path: str, depth: int):
        if depth > 10:
            return
        try:
            children = await node.get_children()
        except:
            return
        for child in children:
            try:
                display = (await child.read_display_name()).Text or str(child.nodeid)
                node_class = str(await child.read_node_class())
                child_path = f"{path}/{display}"
                row = {
                    "nodeId": child.nodeid.to_string(),
                    "displayName": display,
                    "nodeClass": node_class,
                    "path": child_path,
                    "value": "",
                    "dataType": "",
                }
                if "Variable" in node_class:
                    try:
                        val = await child.read_value()
                        row["value"] = str(val)
                        row["dataType"] = str(await child.read_data_type())
                    except: pass
                rows.append(row)
                await self._export_recursive(child, rows, child_path, depth + 1)
            except Exception as e:
                log.debug(f"Export skip {child.nodeid}: {e}")

    # ── Read ─────────────────────────────────────────────────

    def read_values(self, server_id: str, node_ids: List[str]) -> List[Dict]:
        srv = self._get_connected(server_id)
        return self._run(self._async_read(srv, node_ids))

    async def _async_read(self, srv: OpcUaServer, node_ids: List[str]) -> List[Dict]:
        # T07: captura _client localmente e revalida antes de escrever estado (like heartbeat)
        client = srv._client
        if not client or not srv.connected:
            return []
        result = []
        for nid in node_ids:
            try:
                node = client.get_node(nid)
                dv   = await node.read_data_value()  # v10.0.0
                # A: quality real via StatusCode OPC UA
                sc = dv.StatusCode
                if sc is None or sc.is_good():
                    quality = "Good"
                elif sc.is_uncertain():
                    quality = "Uncertain"
                else:
                    quality = "Bad"
                value = dv.Value.Value if (dv.Value is not None and (sc is None or sc.is_good())) else None
                # B: timestamp — SourceTimestamp > ServerTimestamp > _now()
                _ts = dv.SourceTimestamp or dv.ServerTimestamp
                if _ts:
                    ts_str = _ts.isoformat(timespec="microseconds")
                else:
                    ts_str = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="microseconds")
                # T07: revalida client antes de escrever estado (como em _check_heartbeat)
                if srv._client is client:
                    srv.last_seen = _now()
                result.append({
                    "nodeId":    nid,
                    "value":     value,
                    "quality":   quality,
                    "timestamp": ts_str,
                })
            except Exception as e:
                err_str = str(e) or repr(e)
                # C: v10.0.0 — leitura NUNCA altera srv.connected
                # Erro de nó = apenas quality Bad + log DEBUG
                # Sessão morta é detectada por _check_heartbeat() ou poll
                log.debug(f"[SRV:{srv.config.name}] Read {nid}: {err_str}")
                result.append({
                    "nodeId":    nid,
                    "value":     None,
                    "quality":   "Bad",
                    "timestamp": _now(),
                })
        return result

    # ── Helpers ───────────────────────────────────────────────

    def _get_or_raise(self, server_id: str) -> OpcUaServer:
        srv = self._servers.get(server_id)
        if not srv:
            raise ValueError(f"Servidor '{server_id}' não encontrado.")
        return srv

    def _get_connected(self, server_id: str) -> OpcUaServer:
        srv = self._get_or_raise(server_id)
        if not srv.connected:
            raise ConnectionError(f"Não conectado ao servidor '{srv.config.name}'.")
        return srv


# Singleton
_manager: Optional[ConnectionManager] = None

def get_manager() -> ConnectionManager:
    global _manager
    if _manager is None:
        _manager = ConnectionManager()
    return _manager
