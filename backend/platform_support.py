"""Platform paths shared by the Windows and Ubuntu builds.

Windows keeps its historical layout (writable state next to the installed
executable, container engine inside the owned WSL distribution).  Ubuntu
follows the XDG base-directory convention instead: the installed program
under /opt or /usr is read-only for ordinary users, so plugins, logs, the
R library and other writable state live under the user's data directory,
and the container engine is the system Podman (preferred) or Docker
service reached through its Unix socket.
"""
import os
import sys


def is_windows():
    return os.name == 'nt'


def is_linux():
    return sys.platform.startswith('linux')


def data_dir():
    """Writable per-user state directory (Linux only; None elsewhere)."""
    if not is_linux():
        return None
    explicit = os.environ.get('PRIMIGENIUS_DATA_DIR', '').strip()
    if explicit:
        return os.path.abspath(os.path.expanduser(explicit))
    xdg = os.environ.get('XDG_DATA_HOME', '').strip()
    base = os.path.abspath(os.path.expanduser(xdg)) if xdg else os.path.join(
        os.path.expanduser('~'), '.local', 'share')
    return os.path.join(base, 'primigenius')


def _socket_from_env():
    """Explicit container endpoint from the environment, as a socket path."""
    for key in ('PRIMIGENIUS_CONTAINER_SOCKET', 'DOCKER_HOST'):
        value = os.environ.get(key, '').strip()
        if not value:
            continue
        if value.startswith('unix://'):
            return value[len('unix://'):]
        if value.startswith('/') and key == 'PRIMIGENIUS_CONTAINER_SOCKET':
            return value
    return None


def container_socket_candidates():
    """Ordered Unix sockets for a native Podman/Docker engine on Linux."""
    candidates = []
    explicit = _socket_from_env()
    if explicit:
        candidates.append(explicit)
    runtime_dir = os.environ.get('XDG_RUNTIME_DIR', '').strip()
    if runtime_dir:
        candidates.append(os.path.join(runtime_dir, 'podman', 'podman.sock'))
    try:
        uid = os.getuid()
    except AttributeError:  # pragma: no cover - non-POSIX
        uid = None
    if uid is not None:
        candidates.append(f'/run/user/{uid}/podman/podman.sock')
    candidates.extend([
        '/run/podman/podman.sock',
        '/var/run/docker.sock',
        '/run/docker.sock',
    ])
    seen = set()
    unique = []
    for path in candidates:
        if path and path not in seen:
            seen.add(path)
            unique.append(path)
    return unique


def find_container_socket():
    """First existing engine socket, or None when no engine is running."""
    for path in container_socket_candidates():
        if os.path.exists(path):
            return path
    return None


def default_podman_socket():
    """Where a user-level Podman service we start ourselves should listen."""
    runtime_dir = os.environ.get('XDG_RUNTIME_DIR', '').strip()
    if runtime_dir:
        return os.path.join(runtime_dir, 'podman', 'podman.sock')
    try:
        return f'/run/user/{os.getuid()}/podman/podman.sock'
    except AttributeError:  # pragma: no cover - non-POSIX
        return '/run/podman/podman.sock'


def java_executable_name(gui=False):
    if is_windows():
        return 'javaw.exe' if gui else 'java.exe'
    return 'java'
