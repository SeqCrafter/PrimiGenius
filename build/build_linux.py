"""Build Ubuntu x64 packages (.deb and AppImage) for PrimiGenius.

Unlike the Windows installer, the Ubuntu build does not bundle WSL, the
embedded Libpod engine, or a JRE: the application talks to the system
Podman (preferred) or Docker service through its Unix socket, and Java
plugins use a bundled Linux JRE tarball when present, else the system Java.

Prerequisites (Ubuntu 22.04+):
    sudo apt install nodejs npm python3 python3-venv podman
    python3 -m venv .venv && . .venv/bin/activate
    pip install -r backend/requirements-build.txt
    npm ci
    npm run dist:linux            # or: python3 -B build/build_linux.py
"""
import argparse
import datetime
import hashlib
import importlib.util
import json
import os
import pathlib
import shutil
import subprocess
import sys
import tempfile
import time

ROOT = pathlib.Path(__file__).resolve().parents[1]


def run(command, cwd=ROOT, env=None):
    started = time.perf_counter()
    print('[build] ' + ' '.join(str(x) for x in command), flush=True)
    subprocess.run([str(x) for x in command], cwd=cwd, check=True, env=env)
    return time.perf_counter() - started


def check_prerequisites():
    if not sys.platform.startswith('linux'):
        raise RuntimeError('The Ubuntu package must be built on Linux')
    node = shutil.which('node')
    if not node:
        raise RuntimeError('Node.js is not on PATH (sudo apt install nodejs npm)')
    for module in ('PyInstaller', 'flask', 'flask_cors', 'docker', 'requests'):
        if importlib.util.find_spec(module) is None:
            raise RuntimeError(
                f'Missing Python dependency: {module}; run '
                f'"{sys.executable} -m pip install -r backend/requirements-build.txt"')
    for name in ('backend/app.spec', 'build/icon.png',
                 'node_modules/electron-builder/package.json',
                 'node_modules/electron/dist/electron'):
        if not (ROOT / name).is_file():
            raise RuntimeError('Missing build resource: ' + name + ' (run npm ci first)')
    return node


def linux_builder_config(backend_dir, output_dir):
    config = json.loads((ROOT / 'package.json').read_text(encoding='utf-8'))['build']
    for key in ('win', 'nsis', 'publish'):
        config.pop(key, None)
    config['artifactName'] = 'PrimiGenius-${version}-${arch}.${ext}'
    config['directories'] = {'app': str(ROOT), 'output': str(output_dir),
                             'buildResources': str(ROOT / 'build')}
    extra = [
        {'from': str(backend_dir), 'to': 'backend', 'filter': ['**/*']},
        {'from': str(ROOT / 'build' / 'icon.png'), 'to': 'icon.png'},
    ]
    r_env = ROOT / 'runtime' / 'r-environment'
    if (r_env / 'manifest.json').is_file():
        # Offline R bundle is optional on Ubuntu: without stage/ archives the
        # app prepares R online through the container engine instead.
        extra.append({'from': str(r_env), 'to': 'r-environment', 'filter': [
            'manifest.json', 'packages.txt', 'r-packages.txt', 'licenses.tar.gz',
            'Containerfile', 'build.Containerfile',
            'stage/environment.tar.gz', 'stage/environment.tar.xz']})
    jre = ROOT / 'build' / 'jre8-linux.tar.gz'
    if jre.is_file():
        extra.append({'from': str(jre), 'to': 'jre8-linux.tar.gz'})
    config['extraResources'] = extra
    return config


def smoke_test_backend(backend_exe):
    """The frozen backend must report its API port on stdout."""
    with tempfile.TemporaryDirectory(prefix='primigenius-smoke-') as data:
        env = dict(os.environ, PRIMIGENIUS_DATA_DIR=data, PRIMIGENIUS_CHANNEL='stable')
        proc = subprocess.Popen([str(backend_exe)], stdout=subprocess.PIPE,
                                stderr=subprocess.STDOUT, text=True, env=env)
        try:
            deadline = time.monotonic() + 30
            while time.monotonic() < deadline:
                line = proc.stdout.readline()
                if not line:
                    break
                if line.startswith('PRIMIGENIUS_API_PORT='):
                    print('[build] Backend smoke test OK: ' + line.strip(), flush=True)
                    return
            raise RuntimeError('Frozen backend did not report PRIMIGENIUS_API_PORT')
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                proc.kill()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--check', action='store_true',
                        help='Check prerequisites without building')
    parser.add_argument('--targets', default='deb,AppImage',
                        help='Comma-separated electron-builder Linux targets '
                             '(deb, AppImage, dir, tar.gz)')
    args = parser.parse_args()
    targets = [t.strip() for t in args.targets.split(',') if t.strip()]

    node = check_prerequisites()
    if args.check:
        print('[build] Prerequisites verified; no package was built.')
        return

    started = time.perf_counter()
    timings = {}
    timings['ui_compile'] = run([node, ROOT / 'node_modules/typescript/bin/tsc',
                                 '-p', ROOT / 'tsconfig.vector.json'])
    timings['preview_compile'] = run([node, ROOT / 'build/build_preview.js'])

    output_root = ROOT / 'dist_output'
    output_root.mkdir(exist_ok=True)
    output = pathlib.Path(tempfile.mkdtemp(
        prefix=datetime.datetime.now().strftime('linux-%Y%m%d-%H%M%S-'), dir=output_root))
    work = pathlib.Path(tempfile.mkdtemp(prefix='linux-build-', dir=ROOT / 'build'))
    try:
        timings['backend_freeze'] = run(
            [sys.executable, '-m', 'PyInstaller', 'app.spec', '--noconfirm',
             '--distpath', work / 'backend', '--workpath', work / 'pyinstaller'],
            cwd=ROOT / 'backend')
        backend = work / 'backend' / 'app'
        backend_exe = backend / 'app'
        if not backend_exe.is_file():
            raise RuntimeError('Backend executable was not generated')
        backend_exe.chmod(0o755)
        smoke_test_backend(backend_exe)

        config = linux_builder_config(backend, output)
        config_path = work / 'electron-builder.linux.json'
        config_path.write_text(json.dumps(config, ensure_ascii=False, indent=2),
                               encoding='utf-8')
        builder = ROOT / 'node_modules' / '.bin' / 'electron-builder'
        timings['desktop_package'] = run(
            [builder, '--config', config_path, '--linux', *targets,
             '--x64', '--publish', 'never'])

        artifacts = sorted(p for p in output.iterdir()
                           if p.is_file() and p.suffix in ('.deb', '.AppImage', '.gz'))
        if targets != ['dir'] and not artifacts:
            raise RuntimeError('Expected at least one Linux package in ' + str(output))
        report = {'artifacts': [], 'build_seconds': time.perf_counter() - started,
                  'stage_seconds': timings, 'targets': targets, 'published': False}
        for artifact in artifacts:
            digest = hashlib.file_digest(artifact.open('rb'), 'sha256').hexdigest()
            report['artifacts'].append({'file': artifact.name, 'sha256': digest,
                                        'bytes': artifact.stat().st_size})
            print(f'[build] SUCCESS: {artifact}\n[build] SHA256: {digest}', flush=True)
        (output / 'build-result.json').write_text(
            json.dumps(report, indent=2), encoding='utf-8')
    finally:
        if work.resolve().parent != (ROOT / 'build').resolve() or not work.name.startswith('linux-build-'):
            raise RuntimeError('Unexpected scratch path; refusing cleanup')
        shutil.rmtree(work, ignore_errors=True)


if __name__ == '__main__':
    main()
