import os
import subprocess
import sys
import unittest
from unittest import mock

TESTS_DIR = os.path.dirname(os.path.abspath(__file__))
if TESTS_DIR not in sys.path:
    sys.path.insert(0, TESTS_DIR)

from test_listener_inputs import _load_listener  # noqa: E402


def done(stdout="", returncode=0):
    return subprocess.CompletedProcess(args=[], returncode=returncode, stdout=stdout, stderr="")


class PaperOutTests(unittest.TestCase):
    def setUp(self):
        self.L = _load_listener()

    def test_panel_messages_for_an_empty_tray(self):
        for text in ("No Paper", "No Paper T1", "Load Paper", "Paper Empty", "Out of Paper"):
            self.assertTrue(self.L.classify_paper(text), text)
        for text in (None, "", "Ready", "Sleep", "Toner Low", "Paper Jam Inside"):
            self.assertFalse(self.L.classify_paper(text), text)

    def fake_run(self, reasons):
        def run(cmd, *a, **k):
            if cmd[0] == "ipptool":
                return done(f"        printer-state-reasons (keyword) = {reasons}\n")
            if cmd[:2] == ["lpstat", "-p"]:
                return done(f"printer {cmd[2]} now printing {cmd[2]}-4.  enabled since today\n")
            return done()
        return run

    def test_cups_live_state_reason_is_read(self):
        with mock.patch.object(self.L.subprocess, "run", self.fake_run("media-empty-error")):
            self.assertTrue(self.L.cups_paper_empty("Some_Printer"))

    def test_a_leftover_state_reason_does_not_block_new_jobs(self):
        # Only the in-flight job check uses it; the pre-print gate must not, or one stale flag stops every job.
        with mock.patch.object(self.L.subprocess, "run", self.fake_run("media-empty-error")):
            ok, _ = self.L.is_printer_online("Some_Printer")
        self.assertTrue(ok)

    def test_healthy_state_reason_keeps_printer_online(self):
        with mock.patch.object(self.L.subprocess, "run", self.fake_run("none")):
            ok, _ = self.L.is_printer_online("Some_Printer")
        self.assertTrue(ok)

    def test_missing_ipptool_does_not_fail_a_job(self):
        def run(cmd, *a, **k):
            if cmd[0] == "ipptool":
                raise FileNotFoundError("ipptool")
            return self.fake_run("none")(cmd)
        with mock.patch.object(self.L.subprocess, "run", run):
            self.assertFalse(self.L.cups_paper_empty("Some_Printer"))

    def test_health_publish_carries_paper_out_flag(self):
        db = mock.MagicMock()
        with mock.patch.object(self.L, "db", db), mock.patch.object(self.L, "KIOSK_ID", "SV-002"):
            self.L.publish_printer_health("Brother_HL_L2440DW_series", {"display": "No Paper", "pagecount": 5})
        payload = db.collection.return_value.document.return_value.set.call_args[0][0]
        self.assertTrue(payload["SV-002-BW"]["paperOut"])


if __name__ == "__main__":
    unittest.main()
