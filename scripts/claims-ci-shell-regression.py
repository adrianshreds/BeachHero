"""Offline exact-workflow shell exercise. Harmless owned children, no listeners."""
import ctypes
import json
import os
from pathlib import Path
import shlex
import signal
import subprocess
import sys
import tempfile
import time


def identity(pid):
    try:
        return Path(f'/proc/{pid}/stat').read_text().rsplit(') ', 1)[1].split()[19]
    except FileNotFoundError:
        return None


def record(kind):
    pid = os.getpid()
    Path(os.environ['PROBE_DIR'], str(pid) + '.json').write_text(json.dumps({'pid': pid, 'start': identity(pid), 'double': kind, 'argv': sys.argv[2:]}))


def fixture(kind):
    mode = os.environ['PROBE_CASE']
    if kind == '--child' and mode == 'term-resistant':
        signal.signal(signal.SIGTERM, signal.SIG_IGN)
    record(kind)
    if kind == '--child':
        if mode == 'early-exit':
            return 3
        while True:
            time.sleep(.05)
    if kind == '--curl':
        time.sleep(10 if mode == 'hung-readiness' else .06)
        return 0
    return 7 if mode in ('test-failure', 'term-resistant') else 0


def main(mode):
    # Own/adopt only this helper's descendants; never scan/kill foreign processes.
    if ctypes.CDLL(None).prctl(36, 1, 0, 0, 0) != 0:
        raise RuntimeError('subreaper prerequisite failed')
    root = Path(__file__).resolve().parent.parent
    text = (root / '.github/workflows/supabase.yml').read_text()
    block = text.split('      - name: Invite HTTP journey (HERO-24)\n', 1)[1].split('\n      - name:', 1)[0]
    body = block.split('        run: |\n', 1)[1]
    script = '\n'.join(line[10:] for line in body.splitlines())
    # Explicit timing seam only; commands and cleanup implementation stay exact.
    script = script.replace('readiness_budget = 60.0', 'readiness_budget = 0.35').replace('term_grace = 5.0', 'term_grace = 0.15').replace('kill_grace = 5.0', 'kill_grace = 0.5')
    script = script.replace('seq 1 60', 'seq 1 3').replace('sleep 1', 'sleep 0.05')
    with tempfile.TemporaryDirectory(prefix='claims-ci-', dir=os.environ['TMPDIR']) as tmp:
        directory = Path(tmp)
        for command, kind in [('node', '--child'), ('curl', '--curl'), ('npm', '--test')]:
            wrapper = directory / command
            wrapper.write_text('#!/bin/sh\nexec ' + shlex.quote(sys.executable) + ' ' + shlex.quote(str(Path(__file__).resolve())) + ' ' + kind + ' "$@"\n')
            wrapper.chmod(0o700)
        env = {k: v for k, v in os.environ.items() if k in ('PATH', 'TMPDIR', 'HOME', 'LANG')}
        env.update(PATH=str(directory) + ':' + env['PATH'], PROBE_DIR=tmp, PROBE_CASE=mode)
        start = time.monotonic()
        bystander = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(10)'])
        child = subprocess.Popen(['bash', '-c', script], env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        timed_out = False
        try:
            stdout, stderr = child.communicate(timeout=2.5)
        except subprocess.TimeoutExpired:
            timed_out = True
            child.kill()
            stdout, stderr = child.communicate(timeout=1)
        finally:
            if child.poll() is None:
                child.kill()
                child.wait(timeout=1)
            rows = [json.loads(p.read_text()) for p in directory.glob('*.json')]
            unrelated_alive = bystander.poll() is None
            bystander.kill()
            bystander.wait(timeout=1)
            # Capture pre-finalizer state so cleanup defects cannot be hidden by us.
            before_finalizer = [row['pid'] for row in rows if identity(row['pid']) == row['start']]
            for row in rows:
                if identity(row['pid']) != row['start']:
                    continue
                try:
                    fd = os.pidfd_open(row['pid'])
                    try:
                        if identity(row['pid']) == row['start']:
                            signal.pidfd_send_signal(fd, signal.SIGKILL)
                    finally:
                        os.close(fd)
                except ProcessLookupError:
                    pass
            until = time.monotonic() + 1
            while time.monotonic() < until:
                try:
                    pid, _ = os.waitpid(-1, os.WNOHANG)
                    if pid == 0:
                        time.sleep(.01)
                except ChildProcessError:
                    break
            after = [row['pid'] for row in rows if identity(row['pid']) == row['start']]
        result = {'case': mode, 'status': child.returncode, 'timedOut': timed_out,
                  'elapsed': time.monotonic() - start, 'children': rows,
                  'beforeParentFinalizer': before_finalizer, 'afterParentFinalizer': after,
                  'unrelatedOwnedControlSurvived': unrelated_alive,
                  'stdout': stdout, 'stderr': stderr}
        print(json.dumps(result))
        assert not after, 'parent could not settle exact owned fixture children'
        assert unrelated_alive, 'workflow killed unrelated owned control'
        assert not timed_out, 'workflow shell exceeded harmless-child deadline'
        assert not before_finalizer, 'workflow leaked children before parent finalizer'
        assert child.returncode == (0 if mode == 'success' else 7 if mode in ('test-failure', 'term-resistant') else 1), 'original failure status not preserved'


def acquisition(mode):
    root = Path(__file__).resolve().parent.parent
    text = (root / '.github/workflows/supabase.yml').read_text()
    block = text.split('      - name: Invite HTTP journey (HERO-24)\n', 1)[1].split('\n      - name:', 1)[0]
    script = '\n'.join(line[10:] for line in block.split('        run: |\n', 1)[1].splitlines())
    code = script.split("python3 - <<'PY'\n", 1)[1].rsplit('\nPY', 1)[0]
    code = code.replace('term_grace = 5.0', 'term_grace = 0.15').replace('kill_grace = 5.0', 'kill_grace = 0.5')
    real_popen, real_run = subprocess.Popen, subprocess.run
    original = {sig: signal.getsignal(sig) for sig in (signal.SIGTERM, signal.SIGINT)}
    owned, scope, result = [], {}, {'case': mode}
    control = real_popen([sys.executable, '-c', 'import time; time.sleep(10)'])
    def acquire(args, **kwargs):
        if args == ['npm', 'run', 'test:invite-http']:
            child = real_popen([sys.executable, '-c', 'raise SystemExit(' + ('7' if mode == 'cleanup-failure' else '0') + ')'])
            owned.append(child)
            return child
        assert args == ['node', 'node_modules/next/dist/bin/next', 'start', '--hostname', '127.0.0.1', '--port', '3000']
        child = real_popen([sys.executable, '-c', 'import signal,time; signal.signal(signal.SIGTERM,signal.SIG_IGN); print("ready",flush=True); time.sleep(10)'], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        owned.append(child)  # Independent safety ownership BEFORE injected signal.
        import select
        assert select.select([child.stdout], [], [], 1)[0], 'child readiness timed out'
        assert child.stdout.readline() == b'ready\n'
        child.stdout.close()
        terminate, wait = child.terminate, child.wait
        if mode.startswith('cleanup-'):
            def interrupted_cleanup():
                os.kill(os.getpid(), signal.SIGTERM)
                os.kill(os.getpid(), signal.SIGINT)
                terminate()
            child.terminate = interrupted_cleanup
        if mode == 'acquisition-repeat':
            def repeated_wait(*args, **kwargs):
                os.kill(os.getpid(), signal.SIGINT)
                os.kill(os.getpid(), signal.SIGTERM)
                return wait(*args, **kwargs)
            child.wait = repeated_wait
        if mode.startswith('acquisition-'):
            os.kill(os.getpid(), signal.SIGINT if mode == 'acquisition-int' else signal.SIGTERM)
            if mode == 'acquisition-repeat':
                os.kill(os.getpid(), signal.SIGINT)
        return child
    def command(args, **kwargs):
        if args[0] == 'curl':
            return subprocess.CompletedProcess(args, 0)
        assert args == ['npm', 'run', 'test:invite-http']
        return subprocess.CompletedProcess(args, 7 if mode == 'cleanup-failure' else 0)
    try:
        subprocess.Popen, subprocess.run = acquire, command
        try:
            exec(compile(code, 'actual-inline-owner-acquisition-seam', 'exec'), scope)
        except SystemExit as error:
            result['workflowExit'] = error.code
        result['handleRetained'] = scope.get('server') is (owned[0] if owned else None)
        result['beforeSafetyFinalizer'] = [p.pid for p in owned if p.poll() is None]
        result['controlSurvived'] = control.poll() is None
    finally:
        subprocess.Popen, subprocess.run = real_popen, real_run
        for sig, handler in original.items():
            signal.signal(sig, handler)
        for child in owned:
            # Restore exact real handle methods before independent safety cleanup.
            child.wait = subprocess.Popen.wait.__get__(child)
            child.terminate = subprocess.Popen.terminate.__get__(child)
            if child.poll() is None:
                child.kill()
            child.wait(timeout=1)
        control.kill()
        control.wait(timeout=1)
        result['readbacks'] = [{'pid': p.pid, 'returncode': p.returncode, 'procAbsent': not Path(f'/proc/{p.pid}').exists()} for p in owned]
    print(json.dumps(result))
    assert result['handleRetained'], 'owner lost post-spawn/pre-return handle'
    assert not result['beforeSafetyFinalizer'], 'workflow leaked acquired child'
    assert result['controlSurvived'] and all(p['procAbsent'] for p in result['readbacks'])
    expected = 130 if mode == 'acquisition-int' else 7 if mode == 'cleanup-failure' else 143
    assert result['workflowExit'] == expected, 'cancellation/primary failure status lost'


def invite(mode):
    """Actual owner, real harmless executables/waits, independent bounded safety owner."""
    root = Path(__file__).resolve().parent.parent
    text = (root / '.github/workflows/supabase.yml').read_text()
    block = text.split('      - name: Invite HTTP journey (HERO-24)\n', 1)[1].split('\n      - name:', 1)[0]
    script = '\n'.join(line[10:] for line in block.split('        run: |\n', 1)[1].splitlines())
    code = script.split("python3 - <<'PY'\n", 1)[1].rsplit('\nPY', 1)[0]
    code = code.replace('invite_budget = 120.0', 'invite_budget = 0.3').replace('term_grace = 5.0', 'term_grace = 0.15').replace('kill_grace = 5.0', 'kill_grace = 0.5')
    real_popen, real_run = subprocess.Popen, subprocess.run
    original = {sig: signal.getsignal(sig) for sig in (signal.SIGTERM, signal.SIGINT, signal.SIGALRM)}
    owned, scope, result = [], {}, {'case': mode, 'watchdogRequired': False}
    control = real_popen([sys.executable, '-c', 'import time; time.sleep(10)'])
    class SafetyDeadline(BaseException):
        pass
    def watchdog(signum, frame):
        result['watchdogRequired'] = True
        result['pendingSignalAtWatchdog'] = scope.get('stop_signal')
        result['aliveAtWatchdog'] = [p.pid for p in owned if p.poll() is None]
        raise SafetyDeadline()
    def cancel_wait(signum, frame):
        signal.signal(signal.SIGALRM, watchdog)
        signal.setitimer(signal.ITIMER_REAL, 1.5)
        os.kill(os.getpid(), signal.SIGINT if mode == 'invite-int' else signal.SIGTERM)
    def acquire(args, **kwargs):
        if args[0] == 'node':
            assert args == ['node', 'node_modules/next/dist/bin/next', 'start', '--hostname', '127.0.0.1', '--port', '3000']
            kind = 'server'
        else:
            assert args == ['npm', 'run', 'test:invite-http']
            kind = 'invite'
        exit_code = 7 if mode in ('invite-failure', 'invite-failure-cleanup') else 0
        finish = f'raise SystemExit({exit_code})' if kind == 'invite' and mode in ('invite-success', 'invite-failure', 'invite-failure-cleanup') else 'time.sleep(10)'
        child = real_popen([sys.executable, '-c', 'import signal,time; signal.signal(signal.SIGTERM,signal.SIG_IGN); print("ready",flush=True); ' + finish], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        owned.append(child)  # Safety ownership precedes all injected cancellation.
        import select
        assert select.select([child.stdout], [], [], 1)[0], 'fixture readiness timed out'
        assert child.stdout.readline() == b'ready\n'
        child.stdout.close()
        child.stdout = None  # Real subprocess.run must not read our consumed readiness pipe.
        if mode in ('invite-repeat', 'invite-failure-cleanup'):
            terminate = child.terminate
            def repeated_cleanup():
                os.kill(os.getpid(), signal.SIGTERM)
                os.kill(os.getpid(), signal.SIGINT)
                terminate()
            child.terminate = repeated_cleanup
        if kind == 'invite':
            if mode.startswith('invite-acquisition-'):
                os.kill(os.getpid(), signal.SIGINT if mode.endswith('-int') else signal.SIGTERM)
            elif mode in ('invite-term', 'invite-int', 'invite-repeat'):
                signal.signal(signal.SIGALRM, cancel_wait)
                signal.setitimer(signal.ITIMER_REAL, .1)
        return child
    def command(args, **kwargs):
        if args[0] == 'curl':
            return subprocess.CompletedProcess(args, 0)
        assert args == ['npm', 'run', 'test:invite-http']
        return real_run(args, **kwargs)  # RED retains the genuine blocking wait.
    try:
        signal.signal(signal.SIGALRM, watchdog)
        signal.setitimer(signal.ITIMER_REAL, 1.5)
        subprocess.Popen, subprocess.run = acquire, command
        try:
            exec(compile(code, 'actual-inline-owner-invite-seam', 'exec'), scope)
        except SystemExit as error:
            result['workflowExit'] = error.code
        except SafetyDeadline:
            pass
        result['beforeSafetyFinalizer'] = [p.pid for p in owned if p.poll() is None]
        result['controlSurvived'] = control.poll() is None
        result['retainedHandles'] = scope.get('server') is owned[0] and scope.get('test_child') is (owned[1] if len(owned) > 1 else None)
        result['beforeReadbacks'] = [{'pid': p.pid, 'start': identity(p.pid), 'returncode': p.returncode, 'procAbsent': not Path(f'/proc/{p.pid}').exists()} for p in owned]
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0)
        subprocess.Popen, subprocess.run = real_popen, real_run
        for sig, handler in original.items():
            signal.signal(sig, handler)
        for child in owned + [control]:
            child.wait = real_popen.wait.__get__(child)
            child.terminate = real_popen.terminate.__get__(child)
            if child.poll() is None:
                child.kill()
            child.wait(timeout=1)
        result['afterReadbacks'] = [{'pid': p.pid, 'returncode': p.returncode, 'procAbsent': not Path(f'/proc/{p.pid}').exists()} for p in owned + [control]]
    print(json.dumps(result))
    assert not result['watchdogRequired'], 'owner did not reach bounded cleanup before safety watchdog'
    if mode not in ('invite-success', 'invite-failure', 'invite-failure-cleanup'):
        assert result['retainedHandles'], 'owner lost an acquired child handle'
    assert not result['beforeSafetyFinalizer'] and all(p['procAbsent'] for p in result['beforeReadbacks']), 'owned fixtures remain before fallback cleanup'
    assert result['controlSurvived'] and all(p['procAbsent'] for p in result['afterReadbacks'])
    expected = 124 if mode == 'invite-hung' else 130 if mode in ('invite-int', 'invite-acquisition-int') else 7 if mode in ('invite-failure', 'invite-failure-cleanup') else 0 if mode == 'invite-success' else 143
    assert result['workflowExit'] == expected, 'timeout/cancellation/primary failure status lost'


if __name__ == '__main__':
    if sys.argv[1].startswith('invite-'):
        invite(sys.argv[1])
    elif sys.argv[1].startswith(('acquisition-', 'cleanup-')):
        acquisition(sys.argv[1])
    elif sys.argv[1] in ('--child', '--curl', '--test'):
        sys.exit(fixture(sys.argv[1]))
    else:
        main(sys.argv[1])

