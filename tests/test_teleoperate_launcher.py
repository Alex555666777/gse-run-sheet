"""Exercise the generated launcher in a PTY with a fake CLI, never robot hardware."""

import errno
import json
import os
from pathlib import Path
import pty
import re
import select
import shlex
import signal
import subprocess
import sys
import tempfile
import time
import unittest


ROOT = Path(__file__).resolve().parents[1]
SOURCE = (ROOT / "index.html").read_text()
DATA_START = re.search(r"const DATA\s*=\s*", SOURCE).end()
DATA, _ = json.JSONDecoder().raw_decode(SOURCE[DATA_START:])
STEPS = {
    route: next(step for step in config["steps"] if step["key"] == "A10")
    for route, config in DATA["routes"].items()
}


def python_command():
    words = shlex.split(next(iter(STEPS.values()))["cmds"][0])
    index = words.index("python")
    assert words[index + 1] == "-c" and words[-1] == ")"
    return words[index + 2], words[index + 3 : -1]


def run_fake_cli(mode, exit_key=None):
    wrapper, arguments = python_command()
    # Report cleanup after the wrapper, even when the simulated connection fails.
    bootstrap = """import atexit, termios, threading
initial = termios.tcgetattr(0)
def report_cleanup():
    watchers = [t for t in threading.enumerate() if 'watch_for_exit' in t.name]
    print('WATCHERS_AT_EXIT=' + str(len(watchers)), flush=True)
    restored = termios.tcgetattr(0)
    # macOS may set PENDIN when restoring canonical input; it is kernel state.
    initial[3] &= ~getattr(termios, 'PENDIN', 0)
    restored[3] &= ~getattr(termios, 'PENDIN', 0)
    print('TTY_RESTORED=' + str(restored == initial), flush=True)
    if restored != initial:
        print('TTY_DIFFERENCES=' + repr([(i, a, b) for i, (a, b) in enumerate(zip(initial, restored)) if a != b]), flush=True)
atexit.register(report_cleanup)
""" + "\nexec(compile(" + repr(wrapper) + ", '<launcher>', 'exec'))\n"

    with tempfile.TemporaryDirectory() as directory:
        cli = Path(directory) / "lerobot-teleoperate"
        cli.write_text("""import os, time
if os.environ['TEST_MODE'] == 'failure':
    raise ConnectionError('SIMULATED motor 6 communication failure')
print('FAKE_TELEOP_READY', flush=True)
if os.environ['TEST_MODE'] == 'wait':
    while True:
        time.sleep(0.05)
""")
        cli.chmod(0o700)
        environment = dict(os.environ, TEST_MODE=mode)
        environment["PATH"] = directory + os.pathsep + environment["PATH"]
        pid, terminal = pty.fork()
        if pid == 0:
            os.execve(sys.executable, [sys.executable, "-c", bootstrap, *arguments], environment)

        chunks = []
        sent = False
        status = None
        deadline = time.monotonic() + 8
        try:
            while time.monotonic() < deadline:
                if select.select([terminal], [], [], 0.05)[0]:
                    try:
                        chunk = os.read(terminal, 65536)
                    except OSError as error:
                        if error.errno != errno.EIO:
                            raise
                        break
                    if not chunk:
                        break
                    chunks.append(chunk)
                    if exit_key and not sent and b"FAKE_TELEOP_READY" in b"".join(chunks):
                        os.write(terminal, exit_key)
                        sent = True
            else:
                raise AssertionError("Launcher did not stop within eight seconds")
            _, status = os.waitpid(pid, 0)
        finally:
            os.close(terminal)
            if status is None:
                os.kill(pid, signal.SIGKILL)
                os.waitpid(pid, 0)
        return os.waitstatus_to_exitcode(status), b"".join(chunks).decode(errors="replace")


class TeleoperateLauncherTest(unittest.TestCase):
    def test_all_routes_use_terminal_only_and_valid_shell(self):
        self.assertEqual(set(STEPS), {"mini", "mac_mini", "mac_rtx"})
        for route, step in STEPS.items():
            with self.subTest(route=route):
                command = step["cmds"][0]
                words = shlex.split(command)
                self.assertIn("--display_data=false", words)
                self.assertIn("--robot.cameras={}", words)
                self.assertNotIn("rerun", command.lower())
                self.assertNotIn("Rerun", json.dumps(step))
                subprocess.run(["zsh", "-n"], input=command, text=True, check=True, capture_output=True)

    def assert_clean_shutdown(self, output):
        self.assertIn("WATCHERS_AT_EXIT=0", output)
        self.assertIn("TTY_RESTORED=True", output)
        self.assertNotIn("Bad file descriptor", output)
        self.assertNotIn("Exception in thread", output)

    def test_connection_failure_preserves_error_and_cleans_up(self):
        code, output = run_fake_cli("failure")
        self.assertEqual(code, 1, output)
        self.assertIn("ConnectionError: SIMULATED motor 6 communication failure", output)
        self.assert_clean_shutdown(output)

    def test_normal_return_cleans_up(self):
        code, output = run_fake_cli("return")
        self.assertEqual(code, 0, output)
        self.assert_clean_shutdown(output)

    def test_e_stops_without_enter(self):
        for key in (b"e", b"E"):
            with self.subTest(key=key):
                code, output = run_fake_cli("wait", key)
                self.assertEqual(code, 0, output)
                self.assert_clean_shutdown(output)


if __name__ == "__main__":
    unittest.main()
