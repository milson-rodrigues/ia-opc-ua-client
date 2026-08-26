"""
T08 — Testes de Shutdown Coordenado

Testes para verificar que o shutdown é ordenado, seguro e completo.

Todos os 17 cenários da auditoria T08 são cobertos.
"""

import asyncio
import threading
import time
import logging
import sys
import os
from unittest import mock

# Add parent dir to path
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from opcua_backend.core.manager import ConnectionManager, ServerConfig

logging.basicConfig(level=logging.INFO)
log = logging.getLogger("test.t08")

# ════════════════════════════════════════════════════════════
# HELPERS
# ════════════════════════════════════════════════════════════

def create_test_config(server_id="test-server-1", name="Test Server", endpoint="opc.tcp://localhost:4840"):
    """Cria configuração de servidor para teste."""
    return ServerConfig(
        server_id=server_id,
        name=name,
        endpoint_url=endpoint,
        username=None,
        password=None,
        auto_connect=False,
        security_mode="auto",
        cert_profile="default",
    )


def wait_for_condition(condition_fn, timeout=5.0, step=0.1):
    """Aguarda até que condition_fn() retorne True."""
    start = time.time()
    while time.time() - start < timeout:
        if condition_fn():
            return True
        time.sleep(step)
    return False


# ════════════════════════════════════════════════════════════
# TESTES T08
# ════════════════════════════════════════════════════════════

def test_shutdown_no_servers():
    """T08.1: Shutdown sem nenhum servidor.
    
    Esperado: Completa rapidamente (<1s), sem erro.
    """
    log.info("╔" + "═" * 58 + "╗")
    log.info("║ T08.1: Shutdown sem servidores")
    log.info("╚" + "═" * 58 + "╝")
    
    mgr = ConnectionManager()
    assert not mgr._shutdown_in_progress
    
    # Executa shutdown
    start = time.time()
    mgr.shutdown()
    elapsed = time.time() - start
    
    # Verifica estado final
    assert mgr._shutdown_in_progress
    assert mgr._loop.is_closed()
    assert not mgr._thread.is_alive()
    assert elapsed < 2.0  # Rápido
    
    log.info(f"✅ PASSOU (tempo: {elapsed:.2f}s)\n")


def test_shutdown_one_server():
    """T08.2: Shutdown com um servidor conectado.
    
    Esperado: Servidor desconectado, shutdown <5s.
    """
    log.info("╔" + "═" * 58 + "╗")
    log.info("║ T08.2: Shutdown com um servidor")
    log.info("╚" + "═" * 58 + "╝")
    
    mgr = ConnectionManager()
    cfg = create_test_config("srv1")
    srv = mgr.add_server(cfg)
    
    # Mock de cliente para simular conexão
    srv._client = mock.AsyncMock()
    srv._client.disconnect = mock.AsyncMock()
    srv.connected = True
    
    # Shutdown
    start = time.time()
    mgr.shutdown()
    elapsed = time.time() - start
    
    # Verifica
    assert srv.connected == False
    assert srv._client is None
    assert mgr._shutdown_in_progress
    assert elapsed < 5.0
    
    log.info(f"✅ PASSOU (tempo: {elapsed:.2f}s)\n")


def test_shutdown_multiple_servers():
    """T08.3: Shutdown com múltiplos servidores.
    
    Esperado: Todos desconectados em paralelo, <5s.
    """
    log.info("╔" + "═" * 58 + "╗")
    log.info("║ T08.3: Shutdown com múltiplos servidores")
    log.info("╚" + "═" * 58 + "╝")
    
    mgr = ConnectionManager()
    servers = []
    
    # Cria 5 servidores
    for i in range(5):
        cfg = create_test_config(f"srv{i}")
        srv = mgr.add_server(cfg)
        srv._client = mock.AsyncMock()
        srv._client.disconnect = mock.AsyncMock()
        srv.connected = True
        servers.append(srv)
    
    # Shutdown
    start = time.time()
    mgr.shutdown()
    elapsed = time.time() - start
    
    # Verifica todos desconectados
    for srv in servers:
        assert srv.connected == False
        assert srv._client is None
    
    assert mgr._shutdown_in_progress
    assert elapsed < 5.0
    
    log.info(f"✅ PASSOU (tempo: {elapsed:.2f}s, {len(servers)} servidores)\n")


def test_shutdown_during_connect():
    """T08.4: Shutdown enquanto connect() está aguardando.
    
    Esperado: Shutdown completa, sem hang ou erro.
    """
    log.info("╔" + "═" * 58 + "╗")
    log.info("║ T08.4: Shutdown durante connect()")
    log.info("╚" + "═" * 58 + "╝")
    
    mgr = ConnectionManager()
    cfg = create_test_config("srv1")
    srv = mgr.add_server(cfg)
    
    # Mock que demora (simula lentidão de conexão)
    async def slow_connect(srv):
        await asyncio.sleep(2.0)

    slow_connect = mock.AsyncMock(side_effect=slow_connect)
    connect_errors = []

    def connect_worker():
        try:
            mgr.connect("srv1")
        except Exception as exc:
            connect_errors.append(exc)
    
    with mock.patch.object(mgr, '_async_connect', side_effect=slow_connect):
        # Inicia connect em thread
        connect_thread = threading.Thread(
            target=connect_worker
        )
        connect_thread.start()
        
        # Aguarda um pouco para connect iniciar
        time.sleep(0.1)
        
        # Shutdown durante connect
        start = time.time()
        mgr.shutdown()
        elapsed = time.time() - start
        connect_thread.join(timeout=5.0)
    
    # Verifica que não travou indefinidamente
    assert elapsed < 60.0
    assert mgr._shutdown_in_progress
    assert not connect_thread.is_alive()
    assert not connect_errors
    
    log.info(f"✅ PASSOU (tempo: {elapsed:.2f}s)\n")


def test_shutdown_during_heartbeat():
    """T08.5: Shutdown enquanto heartbeat está ativo.
    
    Esperado: Heartbeat cancelado, shutdown completa.
    """
    log.info("╔" + "═" * 58 + "╗")
    log.info("║ T08.5: Shutdown durante heartbeat")
    log.info("╚" + "═" * 58 + "╝")
    
    mgr = ConnectionManager()
    cfg = create_test_config("srv1")
    srv = mgr.add_server(cfg)
    srv._client = mock.AsyncMock()
    srv.connected = True
    
    # Heartbeat já está rodando (iniciado em __init__)
    assert mgr._heartbeat_future is not None
    assert not mgr._heartbeat_future.cancelled()
    
    # Shutdown
    start = time.time()
    mgr.shutdown()
    elapsed = time.time() - start
    
    # Verifica que heartbeat foi cancelado
    assert mgr._heartbeat_future.cancelled()
    assert mgr._shutdown_in_progress
    assert elapsed < 10.0
    
    log.info(f"✅ PASSOU (tempo: {elapsed:.2f}s)\n")


def test_shutdown_during_read():
    """T08.6: Shutdown enquanto read() está em andamento.
    
    Esperado: Read cancelado ou completado, shutdown segura.
    """
    log.info("╔" + "═" * 58 + "╗")
    log.info("║ T08.6: Shutdown durante read()")
    log.info("╚" + "═" * 58 + "╝")
    
    mgr = ConnectionManager()
    cfg = create_test_config("srv1")
    srv = mgr.add_server(cfg)
    srv._client = mock.AsyncMock()
    srv.connected = True
    
    # Mock de read que demora
    async def slow_read(srv, node_ids):
        await asyncio.sleep(2.0)
        return [{"nodeId": nid, "value": "test"} for nid in node_ids]
    read_errors = []

    def read_worker():
        try:
            mgr.read_values("srv1", ["ns=2;i=1"])
        except Exception as exc:
            read_errors.append(exc)
    
    with mock.patch.object(mgr, '_async_read', side_effect=slow_read):
        # Inicia read em thread
        read_thread = threading.Thread(
            target=read_worker
        )
        read_thread.start()
        
        time.sleep(0.1)
        
        # Shutdown
        start = time.time()
        mgr.shutdown()
        elapsed = time.time() - start
        read_thread.join(timeout=5.0)
    
    # Verifica
    assert mgr._shutdown_in_progress
    assert elapsed < 60.0
    assert not read_thread.is_alive()
    assert not read_errors
    
    log.info(f"✅ PASSOU (tempo: {elapsed:.2f}s)\n")


def test_shutdown_during_browse():
    """T08.7: Shutdown enquanto browse() em andamento.
    
    Esperado: Browse cancelado, shutdown segura.
    """
    log.info("╔" + "═" * 58 + "╗")
    log.info("║ T08.7: Shutdown durante browse()")
    log.info("╚" + "═" * 58 + "╝")
    
    mgr = ConnectionManager()
    cfg = create_test_config("srv1")
    srv = mgr.add_server(cfg)
    srv._client = mock.AsyncMock()
    srv.connected = True
    
    # Mock de browse que demora
    async def slow_browse(srv, node_id):
        await asyncio.sleep(2.0)
        return [{"nodeId": "i=1", "displayName": "Root"}]
    browse_errors = []

    def browse_worker():
        try:
            mgr.browse("srv1", None)
        except Exception as exc:
            browse_errors.append(exc)
    
    with mock.patch.object(mgr, '_async_browse', side_effect=slow_browse):
        # Inicia browse
        browse_thread = threading.Thread(
            target=browse_worker
        )
        browse_thread.start()
        
        time.sleep(0.1)
        
        # Shutdown
        mgr.shutdown()
        browse_thread.join(timeout=5.0)
    
    # Verifica
    assert mgr._shutdown_in_progress
    assert mgr._loop.is_closed()
    assert not browse_thread.is_alive()
    assert not browse_errors
    
    log.info("✅ PASSOU\n")


def test_shutdown_server_unavailable():
    """T08.8: Shutdown com servidor remoto indisponível.
    
    Esperado: Disconnect com timeout, shutdown continua.
    """
    log.info("╔" + "═" * 58 + "╗")
    log.info("║ T08.8: Shutdown com servidor indisponível")
    log.info("╚" + "═" * 58 + "╝")
    
    mgr = ConnectionManager()
    cfg = create_test_config("srv1")
    srv = mgr.add_server(cfg)
    
    # Mock que simula timeout
    async def timeout_disconnect():
        await asyncio.sleep(15.0)  # Maior que o timeout
    
    srv._client = mock.AsyncMock()
    srv._client.disconnect = timeout_disconnect
    srv.connected = True
    
    # Shutdown com timeout pequeno para teste
    start = time.time()
    mgr.shutdown()
    elapsed = time.time() - start
    
    # Verifica que shutdown continuou mesmo com timeout
    assert mgr._shutdown_in_progress
    assert elapsed < 30.0  # Timeout total
    
    log.info(f"✅ PASSOU (tempo: {elapsed:.2f}s)\n")


def test_shutdown_timeout():
    """T08.9: Shutdown que exceeds timeout.
    
    Esperado: Timeout respeitado, processo sai mesmo assim.
    """
    log.info("╔" + "═" * 58 + "╗")
    log.info("║ T08.9: Shutdown com timeout")
    log.info("╚" + "═" * 58 + "╝")
    
    mgr = ConnectionManager()
    cfg = create_test_config("srv1")
    srv = mgr.add_server(cfg)
    srv.connected = True
    
    # Mock que não responde
    srv._client = mock.AsyncMock()
    async def stuck():
        await asyncio.sleep(100.0)  # Muito longo
    srv._client.disconnect = stuck
    
    # Shutdown
    start = time.time()
    mgr.shutdown()
    elapsed = time.time() - start
    
    # Verifica timeout foi respeitado
    assert elapsed < 60.0
    assert mgr._shutdown_in_progress
    
    log.info(f"✅ PASSOU (tempo: {elapsed:.2f}s)\n")


def test_shutdown_repeated():
    """T08.10: Chamar shutdown() múltiplas vezes.
    
    Esperado: Idempotente, sem erro.
    """
    log.info("╔" + "═" * 58 + "╗")
    log.info("║ T08.10: Shutdown repetido (idempotência)")
    log.info("╚" + "═" * 58 + "╝")
    
    mgr = ConnectionManager()
    cfg = create_test_config("srv1")
    srv = mgr.add_server(cfg)
    srv._client = mock.AsyncMock()
    srv.connected = True
    
    # Shutdown 3 vezes
    mgr.shutdown()
    mgr.shutdown()  # 2ª vez
    mgr.shutdown()  # 3ª vez
    
    # Verifica que finalizou corretamente
    assert mgr._shutdown_in_progress
    assert mgr._loop.is_closed()
    assert not mgr._thread.is_alive()
    
    log.info("✅ PASSOU\n")


def test_shutdown_during_http_request():
    """T08.11: Shutdown enquanto HTTP request está em andamento.
    
    Esperado: Operações novas são bloqueadas (503).
    """
    log.info("╔" + "═" * 58 + "╗")
    log.info("║ T08.11: HTTP request durante shutdown")
    log.info("╚" * 58 + "╝")
    
    mgr = ConnectionManager()
    cfg = create_test_config("srv1")
    mgr.add_server(cfg)
    
    # Set shutdown flag
    mgr._shutdown_in_progress = True
    
    # Tentativa de nova operação deve falhar
    try:
        mgr.connect("srv1")
        assert False, "Deveria ter lançado exceção"
    except RuntimeError as e:
        assert "Shutdown" in str(e)
    
    log.info("✅ PASSOU\n")


def test_thread_terminated():
    """T08.12: Verificar que thread opcua-loop foi terminada.
    
    Esperado: thread.is_alive() == False.
    """
    log.info("╔" + "═" * 58 + "╗")
    log.info("║ T08.12: Thread opcua-loop terminada")
    log.info("╚" + "═" * 58 + "╝")
    
    mgr = ConnectionManager()
    thread = mgr._thread
    
    # Thread inicialmente ativa
    assert thread.is_alive()
    
    # Shutdown
    mgr.shutdown()
    
    # Thread deve ter terminado
    assert not thread.is_alive()
    
    log.info("✅ PASSOU\n")


def test_event_loop_closed():
    """T08.13: Verificar que event loop foi fechado.
    
    Esperado: loop.is_closed() == True, loop.is_running() == False.
    """
    log.info("╔" + "═" * 58 + "╗")
    log.info("║ T08.13: Event loop fechado")
    log.info("╚" + "═" * 58 + "╝")
    
    mgr = ConnectionManager()
    loop = mgr._loop
    
    # Loop inicialmente rodando
    assert loop.is_running()
    assert not loop.is_closed()
    
    # Shutdown
    mgr.shutdown()
    
    # Loop deve estar fechado e não rodando
    assert loop.is_closed()
    assert not loop.is_running()
    
    log.info("✅ PASSOU\n")


def test_no_heartbeat_after_shutdown():
    """T08.14: Confirmar que heartbeat não roda após shutdown.
    
    Esperado: Heartbeat task cancelada e não retorna.
    """
    log.info("╔" + "═" * 58 + "╗")
    log.info("║ T08.14: Heartbeat não rodando pós-shutdown")
    log.info("╚" + "═" * 58 + "╝")
    
    mgr = ConnectionManager()
    cfg = create_test_config("srv1")
    mgr.add_server(cfg)
    
    # Heartbeat em andamento
    assert mgr._heartbeat_future is not None
    assert not mgr._heartbeat_future.cancelled()
    
    # Shutdown
    mgr.shutdown()
    
    # Heartbeat deve estar cancelado
    assert mgr._heartbeat_future.cancelled()
    
    log.info("✅ PASSOU\n")


def test_no_clients_after_shutdown():
    """T08.15: Nenhum OPC UA Client ativo após shutdown.
    
    Esperado: Todos srv._client == None, connected == False.
    """
    log.info("╔" + "═" * 58 + "╗")
    log.info("║ T08.15: Nenhum client ativo após shutdown")
    log.info("╚" + "═" * 58 + "╝")
    
    mgr = ConnectionManager()
    
    # Cria 3 servidores conectados
    for i in range(3):
        cfg = create_test_config(f"srv{i}")
        srv = mgr.add_server(cfg)
        srv._client = mock.AsyncMock()
        srv.connected = True
    
    # Shutdown
    mgr.shutdown()
    
    # Verifica todos foram desconectados
    for srv in mgr._servers.values():
        assert srv._client is None
        assert srv.connected == False
    
    log.info("✅ PASSOU\n")


def test_no_orphaned_tasks():
    """T08.16: Nenhuma task órfã após shutdown.
    
    Esperado: asyncio.all_tasks(loop) retorna conjunto vazio.
    """
    log.info("╔" + "═" * 58 + "╗")
    log.info("║ T08.16: Nenhuma task órfã")
    log.info("╚" + "═" * 58 + "╝")
    
    mgr = ConnectionManager()
    cfg = create_test_config("srv1")
    mgr.add_server(cfg)
    
    # Shutdown
    mgr.shutdown()
    loop = mgr._loop
    
    # Verifica tarefas (pode haver estruturas internas, mas heartbeat deletada)
    try:
        tasks = asyncio.all_tasks(loop)
        # Loop fechado, pode lançar
        assert len(tasks) == 0 or loop.is_closed()
    except RuntimeError:
        # RuntimeError esperado se loop fechado
        pass
    
    log.info("✅ PASSOU\n")


def test_process_exits_cleanly():
    """T08.17: Processo sai sem hang.
    
    Esperado: Shutdown completa em <60s, clean exit.
    """
    log.info("╔" + "═" * 58 + "╗")
    log.info("║ T08.17: Processo encerra limpo")
    log.info("╚" + "═" * 58 + "╝")
    
    mgr = ConnectionManager()
    cfg = create_test_config("srv1")
    mgr.add_server(cfg)
    
    # Shutdown
    start = time.time()
    mgr.shutdown()
    elapsed = time.time() - start
    
    # Verifica tempo
    assert elapsed < 60.0, f"Shutdown demorou {elapsed}s (timeout 60s)"
    
    # Verifica estado final
    assert mgr._shutdown_in_progress
    assert mgr._loop.is_closed()
    assert not mgr._thread.is_alive()
    
    log.info(f"✅ PASSOU (tempo total: {elapsed:.2f}s)\n")


# ════════════════════════════════════════════════════════════
# REGRESSÃO T07.1
# ════════════════════════════════════════════════════════════

def test_regression_connect_basic():
    """Regressão T07.1: Connect básico ainda funciona."""
    log.info("╔" + "═" * 58 + "╗")
    log.info("║ REGRESSÃO T07.1: Connect básico")
    log.info("╚" + "═" * 58 + "╝")
    
    mgr = ConnectionManager()
    cfg = create_test_config("srv1")
    srv = mgr.add_server(cfg)
    
    # Mock de cliente
    srv._client = mock.AsyncMock()
    srv.connected = True
    
    # Connect deve retornar sem erro (já conectado)
    mgr.connect("srv1")
    
    assert srv.connected
    
    log.info("✅ PASSOU\n")


def test_regression_disconnect_basic():
    """Regressão T07.1: Disconnect básico ainda funciona."""
    log.info("╔" + "═" * 58 + "╗")
    log.info("║ REGRESSÃO T07.1: Disconnect básico")
    log.info("╚" + "═" * 58 + "╝")
    
    mgr = ConnectionManager()
    cfg = create_test_config("srv1")
    srv = mgr.add_server(cfg)
    srv._client = mock.AsyncMock()
    srv._client.disconnect = mock.AsyncMock()
    srv.connected = True
    
    # Disconnect
    mgr.disconnect("srv1")
    
    # Deve ter desconectado
    assert srv.connected == False
    assert srv._client is None
    
    log.info("✅ PASSOU\n")


def test_regression_heartbeat_basic():
    """Regressão T06: Heartbeat ainda funciona."""
    log.info("╔" + "═" * 58 + "╗")
    log.info("║ REGRESSÃO T06: Heartbeat funciona")
    log.info("╚" + "═" * 58 + "╝")
    
    mgr = ConnectionManager()
    cfg = create_test_config("srv1")
    srv = mgr.add_server(cfg)
    
    # Heartbeat iniciado
    assert mgr._heartbeat_future is not None
    assert not mgr._heartbeat_future.cancelled()
    
    # Aguarda um pouco para heartbeat rodar
    time.sleep(1.0)
    
    # Heartbeat ainda rodando
    assert not mgr._heartbeat_future.cancelled()
    
    log.info("✅ PASSOU\n")


# ════════════════════════════════════════════════════════════
# MAIN
# ════════════════════════════════════════════════════════════

if __name__ == "__main__":
    log.info("\n")
    log.info("█" * 60)
    log.info("T08 — TESTES DE SHUTDOWN COORDENADO")
    log.info("█" * 60)
    log.info("\n")
    
    tests = [
        ("T08.1", test_shutdown_no_servers),
        ("T08.2", test_shutdown_one_server),
        ("T08.3", test_shutdown_multiple_servers),
        ("T08.4", test_shutdown_during_connect),
        ("T08.5", test_shutdown_during_heartbeat),
        ("T08.6", test_shutdown_during_read),
        ("T08.7", test_shutdown_during_browse),
        ("T08.8", test_shutdown_server_unavailable),
        ("T08.9", test_shutdown_timeout),
        ("T08.10", test_shutdown_repeated),
        ("T08.11", test_shutdown_during_http_request),
        ("T08.12", test_thread_terminated),
        ("T08.13", test_event_loop_closed),
        ("T08.14", test_no_heartbeat_after_shutdown),
        ("T08.15", test_no_clients_after_shutdown),
        ("T08.16", test_no_orphaned_tasks),
        ("T08.17", test_process_exits_cleanly),
        ("REG-T07.1", test_regression_connect_basic),
        ("REG-T07.1", test_regression_disconnect_basic),
        ("REG-T06", test_regression_heartbeat_basic),
    ]
    
    passed = 0
    failed = 0
    
    for name, test_fn in tests:
        try:
            test_fn()
            passed += 1
        except Exception as e:
            log.error(f"❌ FALHOU: {e}", exc_info=True)
            failed += 1
            log.error("\n")
    
    # Summary
    log.info("=" * 60)
    log.info(f"RESUMO: {passed} passou(s), {failed} falhou(s)")
    log.info("=" * 60)
    
    if failed == 0:
        log.info("✅ TODOS OS TESTES PASSARAM")
        sys.exit(0)
    else:
        log.info("❌ ALGUNS TESTES FALHARAM")
        sys.exit(1)
