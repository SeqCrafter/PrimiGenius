"""Ubuntu native-runtime checks: XDG paths, socket discovery, engine probe.

These run on Linux only and use a fake Docker-compatible Unix socket, so no
real Podman/Docker installation is required.
"""
import json
import os
from pathlib import Path
import socket
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'backend'))

import platform_support
from embedded_runtime import EmbeddedRuntime, OwnedDockerClient
from podman_manager import PodmanManager


@unittest.skipUnless(sys.platform.startswith('linux'), 'Ubuntu port tests')
class PlatformSupportTests(unittest.TestCase):
    def test_data_dir_honours_override_and_xdg(self):
        with patch.dict(os.environ, {'PRIMIGENIUS_DATA_DIR': '/tmp/pg-data'}):
            self.assertEqual(platform_support.data_dir(), '/tmp/pg-data')
        env = {'XDG_DATA_HOME': '/tmp/xdg-data'}
        with patch.dict(os.environ, env, clear=False):
            os.environ.pop('PRIMIGENIUS_DATA_DIR', None)
            self.assertEqual(platform_support.data_dir(), '/tmp/xdg-data/primigenius')

    def test_socket_candidates_prefer_explicit_then_rootless_podman(self):
        env = {'PRIMIGENIUS_CONTAINER_SOCKET': '/tmp/custom.sock',
               'XDG_RUNTIME_DIR': '/run/user/1000'}
        with patch.dict(os.environ, env, clear=False):
            os.environ.pop('DOCKER_HOST', None)
            candidates = platform_support.container_socket_candidates()
        self.assertEqual(candidates[0], '/tmp/custom.sock')
        self.assertEqual(candidates[1], '/run/user/1000/podman/podman.sock')
        self.assertIn('/var/run/docker.sock', candidates)

    def test_docker_host_unix_url_is_understood(self):
        with patch.dict(os.environ, {'DOCKER_HOST': 'unix:///tmp/docker.sock'}, clear=False):
            os.environ.pop('PRIMIGENIUS_CONTAINER_SOCKET', None)
            self.assertEqual(platform_support.container_socket_candidates()[0],
                             '/tmp/docker.sock')

    def test_java_executable_name(self):
        self.assertEqual(platform_support.java_executable_name(), 'java')
        self.assertEqual(platform_support.java_executable_name(gui=True), 'java')


class _FakeEngineServer(threading.Thread):
    """Minimal Docker-compatible API over a Unix socket."""

    def __init__(self, socket_path):
        super().__init__(daemon=True)
        self.socket_path = socket_path
        self.requests = []
        self._stop = threading.Event()

    def run(self):
        server = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        server.bind(self.socket_path)
        server.listen(16)
        server.settimeout(0.5)
        while not self._stop.is_set():
            try:
                conn, _ = server.accept()
            except socket.timeout:
                continue
            with conn:
                data = b''
                while b'\r\n\r\n' not in data:
                    chunk = conn.recv(65536)
                    if not chunk:
                        break
                    data += chunk
                head, _, body = data.partition(b'\r\n\r\n')
                length = 0
                for line in head.split(b'\r\n')[1:]:
                    if line.lower().startswith(b'content-length:'):
                        length = int(line.split(b':', 1)[1])
                while len(body) < length:
                    body += conn.recv(65536)
                request_line = head.split(b'\r\n')[0].decode('utf-8', 'replace')
                self.requests.append((request_line, body))
                path = request_line.split(' ')[1]
                if path.endswith('/version'):
                    payload = {'Version': '4.9.3', 'ApiVersion': '1.41',
                               'Components': [{'Name': 'Podman Engine'}]}
                elif '/containers/json' in path:
                    payload = []
                elif '/containers/create' in path:
                    payload = {'Id': 'abc123', 'Warnings': []}
                elif path.endswith('/_ping'):
                    payload = None
                else:
                    payload = {}
                if payload is None:
                    raw = b'OK'
                    content_type = 'text/plain'
                else:
                    raw = json.dumps(payload).encode()
                    content_type = 'application/json'
                conn.sendall(b'HTTP/1.1 200 OK\r\nContent-Type: ' + content_type.encode() +
                             b'\r\nContent-Length: ' + str(len(raw)).encode() +
                             b'\r\nConnection: close\r\n\r\n' + raw)
        server.close()

    def stop(self):
        self._stop.set()


@unittest.skipUnless(sys.platform.startswith('linux'), 'Ubuntu port tests')
class NativeRuntimeTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='pg-linux-test-')
        self.addCleanup(self.temp.cleanup)
        self.data_dir = os.path.join(self.temp.name, 'data')
        self.socket_path = os.path.join(self.temp.name, 'podman.sock')
        env = patch.dict(os.environ, {
            'PRIMIGENIUS_DATA_DIR': self.data_dir,
            'PRIMIGENIUS_CONTAINER_SOCKET': self.socket_path,
            'PRIMIGENIUS_CHANNEL': 'dev',
        }, clear=False)
        env.start()
        self.addCleanup(env.stop)
        singleton = patch.object(PodmanManager, '_instance', None)
        singleton.start()
        self.addCleanup(singleton.stop)
        self.server = _FakeEngineServer(self.socket_path)
        self.server.start()
        self.addCleanup(self.server.stop)
        for _ in range(100):
            if os.path.exists(self.socket_path):
                break
            threading.Event().wait(0.05)

    def manager(self):
        return PodmanManager(str(ROOT))

    def test_manager_uses_xdg_state_and_native_identity(self):
        mgr = self.manager()
        self.assertTrue(mgr.native)
        self.assertEqual(mgr.machine_name, 'native-podman')
        self.assertTrue(mgr.podman_data_dir.startswith(self.data_dir))
        self.assertTrue(mgr.podman_config_dir.startswith(self.data_dir))
        self.assertEqual(mgr.runtime.url, 'unix://' + self.socket_path)
        self.assertEqual(mgr.runtime.status()['transport'], 'unix-socket')

    def test_engine_probe_and_client_over_unix_socket(self):
        mgr = self.manager()
        ok, message = mgr.auto_setup()
        self.assertTrue(ok, message)
        self.assertTrue(mgr.is_engine_ready())
        self.assertEqual(mgr.get_podman_version(), '4.9.3')
        self.assertEqual(mgr.runtime.engine_info['engine'], 'podman')
        client = mgr.get_podman_client()
        self.assertIsNotNone(client)
        self.assertEqual(client.containers.list(), [])

    def test_owned_client_labels_containers_without_windows_paths(self):
        client = OwnedDockerClient(owner='test-owner',
                                   base_url='unix://' + self.socket_path,
                                   version='1.41', timeout=5)
        self.addCleanup(client.close)
        client.api.create_container(
            image='alpine', command=['true'],
            host_config={'Binds': ['/home/user/data:/data:ro']})
        create = [body for line, body in self.server.requests
                  if '/containers/create' in line]
        self.assertEqual(len(create), 1)
        payload = json.loads(create[0])
        self.assertEqual(payload['Labels']['primigenius.owner'], 'test-owner')
        self.assertEqual(payload['HostConfig']['Binds'], ['/home/user/data:/data:ro'])

    def test_host_path_and_shell_snippets_run_natively(self):
        mgr = self.manager()
        self.assertEqual(mgr.host_path_to_wsl('/home/user/a b'),
                         '/home/user/a b')
        result = mgr._run_wsl('echo native-ok', timeout=10)
        self.assertIsNotNone(result)
        self.assertEqual(result.returncode, 0)
        self.assertIn('native-ok', result.stdout)

    def test_system_engine_is_never_removed(self):
        mgr = self.manager()
        ok, message = mgr.machine_remove()
        self.assertFalse(ok)
        self.assertIn('system Podman/Docker', message)
        ok, message = mgr.machine_reset()
        self.assertFalse(ok)

    def test_missing_engine_reports_install_hint(self):
        self.server.stop()
        if os.path.exists(self.socket_path):
            os.unlink(self.socket_path)
        with patch('embedded_runtime.shutil.which', return_value=None), \
                patch('podman_manager.shutil.which', return_value=None):
            runtime = EmbeddedRuntime(self.manager())
            self.assertFalse(runtime.available())
            self.assertIn('apt install podman', runtime.last_error)


if __name__ == '__main__':
    unittest.main()
