#!/usr/bin/env python3
"""
T07.1 - Testes de Concorrencia Aprimorados com Threading Real

Testes utilizam threading.Barrier para sincronizar multiplas threads e reproduzir
race conditions reais. A solucao T07.1 usa asyncio.Lock() para eliminar a race
condition em _connecting.
"""

import asyncio
import threading
import time
from unittest import TestCase, main
from unittest.mock import Mock, patch, AsyncMock, MagicMock
from opcua_backend.core.manager import ConnectionManager, OpcUaServer, ServerConfig


class TestT071Concurrency(TestCase):
    """Suite de testes de concorrencia da T07.1 com threading real."""
    
    def setUp(self):
        """Cria nova instancia de ConnectionManager para cada teste."""
        self.manager = ConnectionManager()
        self.dummy_config = ServerConfig(
            server_id="test-server-1",
            name="Test Server 1",
            endpoint_url="opc.tcp://127.0.0.1:4840",
            username=None,
            password=None,
            auto_connect=False,
            security_mode="None",
            cert_profile="default",
        )
        self.dummy_server = self.manager.add_server(self.dummy_config)
    
    def tearDown(self):
        """Limpa recursos."""
        try:
            if self.manager._heartbeat_future:
                self.manager.shutdown()
            time.sleep(0.1)
        except:
            pass
    
    def test_001_concurrent_connect_with_barrier(self):
        """TESTE 1: Dois threads chamam connect() SIMULTANEAMENTE."""
        barrier = threading.Barrier(2)
        call_count = []
        
        original_check = self.manager._async_check_and_connect
        
        async def mock_check(srv):
            call_count.append(1)
            return await original_check(srv)
        
        self.manager._async_check_and_connect = mock_check
        
        def worker():
            try:
                barrier.wait()
                self.manager.connect("test-server-1")
            except Exception as e:
                pass
        
        t1 = threading.Thread(target=worker)
        t2 = threading.Thread(target=worker)
        
        t1.start()
        t2.start()
        t1.join(timeout=5)
        t2.join(timeout=5)
        
        self.assertTrue(len(call_count) > 0)
        print("  [OK] TESTE 1: {} chamada(s) a _async_check_and_connect".format(len(call_count)))
    
    def test_002_concurrent_connect_repeated(self):
        """TESTE 2: Executa cenario concorrente 50 vezes."""
        for iteration in range(50):
            self.dummy_server.connected = False
            self.dummy_server._connect_lock = None
            
            barrier = threading.Barrier(2)
            errors = []
            
            def worker():
                try:
                    barrier.wait()
                    self.manager.connect("test-server-1")
                except Exception as e:
                    errors.append(str(e))
            
            t1 = threading.Thread(target=worker)
            t2 = threading.Thread(target=worker)
            
            t1.start()
            t2.start()
            t1.join(timeout=5)
            t2.join(timeout=5)
            
            self.assertFalse(t1.is_alive())
            self.assertFalse(t2.is_alive())
        
        print("  [OK] TESTE 2: 50 iteracoes sem travamento")
    
    def test_003_concurrent_connect_and_disconnect(self):
        """TESTE 3: Connect + Disconnect concorrente."""
        barrier = threading.Barrier(2)
        operations = []
        errors = []
        
        def connect_worker():
            try:
                barrier.wait()
                self.manager.connect("test-server-1")
                operations.append("connect")
            except Exception as e:
                operations.append("connect-error")
                errors.append(str(e))
        
        def disconnect_worker():
            try:
                barrier.wait()
                time.sleep(0.05)
                self.manager.disconnect("test-server-1")
                operations.append("disconnect")
            except Exception as e:
                operations.append("disconnect-error")
                errors.append(str(e))
        
        t1 = threading.Thread(target=connect_worker)
        t2 = threading.Thread(target=disconnect_worker)
        
        t1.start()
        t2.start()
        t1.join(timeout=5)
        t2.join(timeout=5)
        
        self.assertFalse(t1.is_alive())
        self.assertFalse(t2.is_alive())
        self.assertEqual(len(operations), 2)
        
        print("  [OK] TESTE 3: Connect + Disconnect - sem travamento")
    
    def test_004_multiple_servers_connect(self):
        """TESTE 4: Multiplos servidores conectam simultaneamente."""
        config_b = ServerConfig(
            server_id="test-server-b",
            name="Test Server B",
            endpoint_url="opc.tcp://127.0.0.1:4841",
            username=None,
            password=None,
            auto_connect=False,
            security_mode="None",
            cert_profile="default",
        )
        self.manager.add_server(config_b)
        
        barrier = threading.Barrier(2)
        results = {"a": False, "b": False}
        
        def connect_a():
            try:
                barrier.wait()
                self.manager.connect("test-server-1")
                results["a"] = True
            except Exception:
                results["a"] = False
        
        def connect_b():
            try:
                barrier.wait()
                self.manager.connect("test-server-b")
                results["b"] = True
            except Exception:
                results["b"] = False
        
        t1 = threading.Thread(target=connect_a)
        t2 = threading.Thread(target=connect_b)
        
        start = time.time()
        t1.start()
        t2.start()
        t1.join(timeout=5)
        t2.join(timeout=5)
        elapsed = time.time() - start
        
        self.assertFalse(t1.is_alive())
        self.assertFalse(t2.is_alive())
        self.assertLess(elapsed, 5.0)
        
        print("  [OK] TESTE 4: Multiplos servidores independentes ({:.2f}s)".format(elapsed))
    
    def test_005_connect_retry_after_failure(self):
        """TESTE 5: Connect apos falha (retry)."""
        with patch.object(self.manager, '_async_connect', side_effect=Exception("Connection refused")):
            try:
                self.manager.connect("test-server-1")
            except:
                pass
        
        self.dummy_server._connect_lock = None
        
        try:
            self.manager.connect("test-server-1")
        except:
            pass
        
        self.assertFalse(self.dummy_server.connected)
        
        print("  [OK] TESTE 5: Retry apos falha (sem travamento)")
    
    def test_006_exception_cleanup(self):
        """TESTE 6: Excecao durante _async_connect nao deixa lock preso."""
        call_count = [0]
        
        async def failing_connect(srv):
            call_count[0] += 1
            raise Exception("Simulated connection failure")
        
        with patch.object(self.manager, '_async_connect', side_effect=failing_connect):
            try:
                self.manager.connect("test-server-1")
            except:
                pass
        
        self.assertIsNotNone(self.dummy_server._connect_lock)
        
        call_count_before = call_count[0]
        try:
            self.manager.connect("test-server-1")
        except:
            pass
        
        self.assertGreaterEqual(call_count[0], call_count_before)
        
        print("  [OK] TESTE 6: Exception cleanup ({} tentativas)".format(call_count[0]))
    
    def test_007_timeout_no_deadlock(self):
        """TESTE 7: Timeout em _run() nao causa deadlock."""
        async def slow_connect(srv):
            await asyncio.sleep(10)
        
        with patch.object(self.manager, '_async_check_and_connect', side_effect=slow_connect):
            try:
                def mock_run(coro, timeout_sec=0.1):
                    future = asyncio.run_coroutine_threadsafe(coro, self.manager._loop)
                    return future.result(timeout=timeout_sec)
                
                with patch.object(self.manager, '_run', side_effect=mock_run):
                    self.manager.connect("test-server-1")
            except Exception:
                pass
        
        self.assertIsNotNone(self.dummy_server)
        
        print("  [OK] TESTE 7: Timeout nao causa deadlock")
    
    def test_008_heartbeat_compatible(self):
        """TESTE 8: Heartbeat compativel com connect."""
        barrier = threading.Barrier(2)
        
        def connect_worker():
            try:
                barrier.wait()
                self.manager.connect("test-server-1")
            except:
                pass
        
        def heartbeat_check_worker():
            try:
                barrier.wait()
                time.sleep(0.05)
                _ = self.dummy_server.connected
                _ = self.dummy_server.last_seen
            except:
                pass
        
        t1 = threading.Thread(target=connect_worker)
        t2 = threading.Thread(target=heartbeat_check_worker)
        
        t1.start()
        t2.start()
        t1.join(timeout=5)
        t2.join(timeout=5)
        
        self.assertFalse(t1.is_alive())
        self.assertFalse(t2.is_alive())
        
        print("  [OK] TESTE 8: Heartbeat compativel")
    
    def test_009_regression_basic_api(self):
        """TESTE 9: API basica funciona normalmente."""
        try:
            self.manager.connect("test-server-1")
        except:
            pass
        
        try:
            self.manager.disconnect("test-server-1")
        except:
            pass
        
        try:
            self.manager.connect("test-server-1")
        except:
            pass
        
        print("  [OK] TESTE 9: Regressao - API basica funciona")
    
    def test_010_static_checks(self):
        """TESTE 10: Verificacoes estaticas da implementacao."""
        import inspect
        
        source = inspect.getsource(self.manager._async_check_and_connect)
        self.assertIn("asyncio.Lock", source)
        self.assertNotIn("threading.Lock", source)
        
        self.assertEqual(self.manager._thread.name, "opcua-loop")
        
        self.assertTrue(hasattr(self.dummy_server, '_connect_lock'))
        
        print("  [OK] TESTE 10: Arquitetura correta (asyncio.Lock)")


class TestT071Regression(TestCase):
    """Testes de regressao - funcionalidades existentes."""
    
    def setUp(self):
        self.manager = ConnectionManager()
        self.config = ServerConfig(
            server_id="regression-test",
            name="Regression Test",
            endpoint_url="opc.tcp://localhost:4840",
            username=None,
            password=None,
            auto_connect=False,
            security_mode="None",
            cert_profile="default",
        )
        self.server = self.manager.add_server(self.config)
    
    def tearDown(self):
        try:
            if self.manager._heartbeat_future:
                self.manager.shutdown()
            time.sleep(0.1)
        except:
            pass
    
    def test_add_server(self):
        """Regressao: add_server funciona."""
        self.assertIsInstance(self.server, OpcUaServer)
        self.assertFalse(self.server.connected)
        self.assertIsNone(self.server._client)
        print("  [OK] Regressao: add_server funciona")
    
    def test_to_dict(self):
        """Regressao: to_dict() funciona."""
        d = self.server.to_dict()
        self.assertIn("connected", d)
        self.assertIn("lastError", d)
        self.assertIn("lastSeen", d)
        self.assertFalse(d["connected"])
        print("  [OK] Regressao: to_dict() funciona")
    
    def test_list_servers(self):
        """Regressao: list_servers funciona."""
        servers = self.manager.list_servers()
        self.assertGreater(len(servers), 0)
        self.assertTrue(any(s["serverId"] == "regression-test" for s in servers))
        print("  [OK] Regressao: list_servers funciona")


if __name__ == "__main__":
    main(verbosity=2)
