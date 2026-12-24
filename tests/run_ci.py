import argparse
import json
import os
from pathlib import Path
import secrets
import socket
import subprocess
import sys
from tempfile import TemporaryDirectory
import time
from urllib.error import URLError
from urllib.parse import urlsplit
from urllib.request import urlopen


ROOT = Path(__file__).resolve().parents[1]
REGRESSION = (
    (sys.executable, 'tests/test_security_headers.py'),
    ('node', '--import', 'tsx', 'tests/test_live_socket_limits.mjs'),
    ('node', '--import', 'tsx', 'tests/test_private_moderation.mjs'),
    ('node', '--import', 'tsx', 'tests/test_password_policy.mjs'),
    ('node', '--import', 'tsx', 'tests/test_batting.mjs'),
    ('node', 'tests/test_commentary_api.mjs'),
    (sys.executable, 'tests/test_commentary_browser.py'),
    ('node', 'tests/test_ask_api.mjs'),
    (sys.executable, 'tests/test_ask_browser.py'),
    (sys.executable, 'tests/test_bonus_browser.py'),
    ('node', 'tests/test_replay_api.mjs'),
    (sys.executable, 'tests/test_spoiler_browser.py'),
    ('node', 'tests/test_predictions_api.mjs'),
    ('node', 'tests/test_auth_api.mjs'),
    (sys.executable, 'tests/test_predictions_browser.py'),
    (sys.executable, 'tests/test_auth_browser.py'),
    ('node', 'tests/test_chat_api.mjs'),
    ('node', 'tests/test_watch_rooms_api.mjs'),
    ('node', 'tests/test_live_match.mjs'),
    (sys.executable, 'tests/test_match_preview.py'),
)


def wait_until_ready(server, base_url):
    deadline = time.monotonic() + 20
    while time.monotonic() < deadline and server.poll() is None:
        try:
            with urlopen(f'{base_url}/api/health', timeout=1) as response:
                if json.load(response) == {'status': 'ok'}:
                    return
        except (OSError, URLError):
            time.sleep(0.15)
    raise RuntimeError('The local release server did not become healthy.')


def latest_delivery(base_url):
    with urlopen(f'{base_url}/api/matches/demo/balls?since=0', timeout=5) as response:
        return json.load(response)['balls'][-1]['seq']


def main():
    parser = argparse.ArgumentParser(description='Test a built Krikbuzz release against local PostgreSQL.')
    parser.add_argument('--load', action='store_true', help='Also run 100- and 200-fan load scenarios.')
    args = parser.parse_args()
    database = urlsplit(os.environ.get('DATABASE_URL', ''))
    if database.hostname not in ('localhost', '127.0.0.1', '::1') or not database.path.endswith('_test'):
        parser.error('DATABASE_URL must point to a dedicated local PostgreSQL database ending in _test.')
    if not (ROOT / 'dist' / 'index.html').exists():
        parser.error('Run npm run build first.')

    with socket.socket() as reserved:
        reserved.bind(('127.0.0.1', 0))
        port = reserved.getsockname()[1]
    base_url = f'http://127.0.0.1:{port}'
    outbox = TemporaryDirectory(prefix='krikbuzz-signup-')
    env = {**os.environ, 'HOST': '127.0.0.1', 'PORT': str(port), 'NODE_ENV': 'production',
           'KRIKBUZZ_TEST_URL': base_url, 'KRIKBUZZ_TEST_LIVE': '1', 'KRIKBUZZ_TEST_CLIENTS': '50',
           'KRIKBUZZ_TEST_PWNED_FIXTURE': '1', 'KRIKBUZZ_TEST_PYTHON': sys.executable,
           'OPENROUTER_API_KEY': 'local-test-fixture', 'AI_COMMENTARY_ENABLED': '1',
           'PRIVATE_ROOM_MODERATION_VERIFIED': '1',
           'DATABASE_MIGRATION_URL': os.environ['DATABASE_URL'], 'ADMIN_MFA_KEY': secrets.token_hex(32),
           'KRIKBUZZ_TEST_MAIL': outbox.name, 'SIGNUP_SMTP_URL': 'smtps://signup-fixture.invalid:465',
           'SIGNUP_FROM_EMAIL': 'signup@example.test'}
    fixture_command = ('node', '--import', 'tsx', 'tests/database_fixture.mjs')
    fixture = json.loads(subprocess.check_output((*fixture_command, 'setup'), cwd=ROOT, text=True, timeout=30))
    # Keep fixture-owner credentials out of the application process.
    server_env = {**env, 'DATABASE_URL': fixture['url'], 'TRUST_LOOPBACK_PROXY': '1'}
    server_env.pop('DATABASE_MIGRATION_URL')
    server_env.pop('PGPASSWORD', None)
    server = None
    security_log = Path(outbox.name) / 'server-stderr.log'
    try:
        with security_log.open('wb') as log:
            server = subprocess.Popen((
                'node', '--import', './tests/mock_pwned_passwords.mjs', '--import', './tests/mock_chat_moderation.mjs',
                '--import', './tests/mock_signup_mail.mjs',
                '--import', 'tsx', 'server/index.ts',
            ), cwd=ROOT, env=server_env, stderr=log)
        wait_until_ready(server, base_url)
        for command in REGRESSION:
            print(f'Running {command[-1]}', flush=True)
            subprocess.run(command, cwd=ROOT, env=env, check=True, timeout=70)
        if args.load:
            for count in ('100', '200'):
                print(f'Running {count}-fan load test', flush=True)
                subprocess.run(('node', 'tests/test_fan_load.mjs'), cwd=ROOT,
                               env={**env, 'KRIKBUZZ_TEST_CLIENTS': count}, check=True, timeout=150)
        print('Running tests/test_crowd_api.mjs', flush=True)
        subprocess.run(('node', 'tests/test_crowd_api.mjs'), cwd=ROOT, env=env, check=True, timeout=55)
        print('Running tests/test_security_audit.mjs', flush=True)
        subprocess.run(('node', '--import', 'tsx', 'tests/test_security_audit.mjs'), cwd=ROOT,
                       env={**env, 'KRIKBUZZ_TEST_SECURITY_LOG': str(security_log)}, check=True, timeout=15)
        print('Testing simulator handoff during an overlapping restart', flush=True)
        with socket.socket() as reserved:
            reserved.bind(('127.0.0.1', 0))
            restart_port = reserved.getsockname()[1]
        restart_url = f'http://127.0.0.1:{restart_port}'
        with (Path(outbox.name) / 'restart-stderr.log').open('wb') as restart_log:
            replacement = subprocess.Popen((
                'node', '--import', './tests/mock_pwned_passwords.mjs', '--import', './tests/mock_chat_moderation.mjs',
                '--import', './tests/mock_signup_mail.mjs', '--import', 'tsx', 'server/index.ts',
            ), cwd=ROOT, env={**server_env, 'PORT': str(restart_port)}, stderr=restart_log)
        try:
            wait_until_ready(replacement, restart_url)
            before = latest_delivery(restart_url)
            deadline = time.monotonic() + 10
            while latest_delivery(restart_url) <= before + 1 and time.monotonic() < deadline:
                time.sleep(0.5)
            if latest_delivery(restart_url) <= before + 1:
                raise AssertionError('The replacement server stopped advancing deliveries during overlap.')
            if os.name == 'nt':
                subprocess.run(('taskkill', '/PID', str(server.pid), '/T', '/F'), capture_output=True, timeout=5)
            else:
                server.terminate()
            server.wait(timeout=5)
            before = latest_delivery(restart_url)
            deadline = time.monotonic() + 10
            while latest_delivery(restart_url) <= before + 1 and time.monotonic() < deadline:
                time.sleep(0.5)
            if latest_delivery(restart_url) <= before + 1:
                raise AssertionError('The replacement server stopped advancing after the old server exited.')
        finally:
            if replacement.poll() is None:
                if os.name == 'nt':
                    subprocess.run(('taskkill', '/PID', str(replacement.pid), '/T', '/F'), capture_output=True, timeout=5)
                else:
                    replacement.terminate()
            replacement.wait(timeout=5)
    finally:
        try:
            if server is not None:
                if server.poll() is None:
                    if os.name == 'nt':
                        subprocess.run(('taskkill', '/PID', str(server.pid), '/T', '/F'),
                                       capture_output=True, timeout=5)
                    else:
                        server.terminate()
                try:
                    server.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    server.kill()
                    server.wait()
        finally:
            try:
                subprocess.run((*fixture_command, 'cleanup', fixture['role']), cwd=ROOT, check=True, timeout=15)
            finally:
                outbox.cleanup()


if __name__ == '__main__':
    main()
