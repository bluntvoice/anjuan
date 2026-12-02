"""Read a loopback port's native Winsock result with a bounded worker."""

import json
import socket
import subprocess
import sys
import time


def classify(code):
    if code == 0:
        return 'listening'
    if code == 10061:
        return 'refused'
    if code == 10060:
        return 'timeout'
    if code is None or code in (10035, 10036, 10037):
        return 'indeterminate'
    return 'unexpected-error'


def _run(command, timeout):
    started = time.monotonic()
    result = {'elapsedMs': None, 'winsock': None, 'workerExit': None, 'status': 'indeterminate'}
    try:
        child = subprocess.run(command, capture_output=True, timeout=timeout,
                               creationflags=subprocess.CREATE_NO_WINDOW, check=False)
        result['workerExit'] = child.returncode
        if child.returncode == 0:
            try:
                raw = json.loads(child.stdout)
                if type(raw) is int:
                    result['winsock'] = raw
                    result['status'] = classify(raw)
            except (ValueError, UnicodeError):
                pass
    except subprocess.TimeoutExpired:
        result['status'] = 'timeout'
    except OSError as error:
        result['workerError'] = error.winerror
    finally:
        result['elapsedMs'] = round((time.monotonic() - started) * 1000)
    return result


def probe(port, timeout=5):
    if type(port) is not int or not 1 <= port <= 65535:
        raise ValueError('expected a TCP port number')
    return _run([sys.executable, '-B', __file__, '--connect', str(port)], timeout)


def self_test():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as server:
        server.bind(('127.0.0.1', 0))
        port = server.getsockname()[1]
        server.listen()
        live = probe(port)
        assert (live['status'], live['winsock']) == ('listening', 0), live
    closed = probe(port)
    assert (closed['status'], closed['winsock']) == ('refused', 10061), closed
    timed_out = _run([sys.executable, '-c', 'import time; time.sleep(2)'], 0.2)
    unknown = _run([sys.executable, '-c', 'print("unreadable")'], 2)
    embedded_timeout = _run([sys.executable, '-c', 'print(10060)'], 2)
    pending = _run([sys.executable, '-c', 'print(10035)'], 2)
    unexpected = _run([sys.executable, '-c', 'print(10013)'], 2)
    assert [r['status'] for r in (timed_out, unknown, embedded_timeout, pending, unexpected)] == [
        'timeout', 'indeterminate', 'timeout', 'indeterminate', 'unexpected-error']
    print(json.dumps({'listener': live, 'closed': closed, 'workerTimeout': timed_out,
                      'invalidResult': unknown, 'winsockTimeout': embedded_timeout,
                      'pendingResult': pending, 'unexpectedError': unexpected}))


if __name__ == '__main__':
    if sys.argv[1:] == ['--self-test']:
        self_test()
    elif len(sys.argv) == 3 and sys.argv[1] == '--connect':
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as client:
            print(client.connect_ex(('127.0.0.1', int(sys.argv[2]))))
    else:
        raise SystemExit('Use --self-test or --connect PORT')
