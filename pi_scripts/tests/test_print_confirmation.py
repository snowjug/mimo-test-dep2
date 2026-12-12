"""The printer's own answer decides whether a job printed, how many pages and sheets it used, and any refund.

Runs against the repo listener (MIMO 2.0). To run the same checks against MIMO 1.0's hand-deployed file:
    LISTENER_UNDER_TEST=/path/to/cv001/firebase_listener.py python -m pytest pi_scripts/tests/test_print_confirmation.py
Printer, CUPS, Firestore and the refund call are faked; nothing is printed.
"""
import importlib.util
import os
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from test_listener_inputs import _install_import_stubs, _load_listener  # noqa: E402

PATH = os.environ.get("LISTENER_UNDER_TEST")
CV001 = bool(PATH)
PRINTER = "Brother_HL_L5210DN_series" if CV001 else "Brother_HL_L2440DW_series"


def _load():
    if not PATH:
        return _load_listener()
    os.environ.setdefault("PRINT_JOURNAL_PATH", os.path.join(tempfile.mkdtemp(), "journal.db"))
    _install_import_stubs()
    spec = importlib.util.spec_from_file_location("listener_under_test", PATH)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


L = _load()


class Clock:
    def __init__(self):
        self.t = 0.0

    def time(self):
        return self.t

    def sleep(self, s):
        self.t += s


def printer(clock, timeline):
    """read_printer_status fake: timeline is [(from_second, pagecount, panel), ...]."""
    def read(_name):
        count, panel = [(c, p) for at, c, p in timeline if at <= clock.t][-1]
        return {"pagecount": count, "display": panel, "status_code": 10001 if panel == "Ready" else 40000, "online": True}
    return read


class FakeDoc:
    count = 0

    def __init__(self):
        FakeDoc.count += 1
        self.id = f"job-confirm-{os.getpid()}-{FakeDoc.count}"
        self.updates = []

    def get(self, *a, **k):
        return mock.Mock(exists=True, to_dict=lambda: {"status": "printing"})

    def update(self, data, *a, **k):
        self.updates.append(dict(data))


class WaitingForThePrinter(unittest.TestCase):
    def verify(self, timeline, expected):
        clock = Clock()
        with mock.patch.object(L, "read_printer_status", printer(clock, timeline)):
            return L.verify_sheets_printed(PRINTER, 100, expected, clock=clock), clock.t

    def test_a_printer_still_saying_printing_is_not_given_up_on(self):
        result, _ = self.verify([(0, 100, "Printing"), (150, 110, "Ready")], 10)
        self.assertEqual(result, ("ok", 10))

    def test_empty_tray_is_reported_within_a_minute_with_the_real_count(self):
        result, waited = self.verify([(0, 100, "Printing"), (5, 104, "No Paper T1")], 20)
        self.assertEqual(result, ("short", 4))
        self.assertLess(waited, 60)

    def test_nothing_out_is_still_reported(self):
        result, _ = self.verify([(0, 100, "Ready")], 3)
        self.assertEqual(result, ("none", 0))


class Counting(unittest.TestCase):
    def test_sheets_used_by_single_and_double_sided_jobs(self):
        self.assertEqual(L.sheets_for(12, 3, "single"), 12)
        self.assertEqual(L.sheets_for(47, 47, "double"), 24)    # odd page count: last sheet is one-sided
        self.assertEqual(L.sheets_for(10, 5, "double"), 6)      # 2 copies of 5 pages = 3 sheets each
        self.assertEqual(L.sheets_for(7, 5, "double"), 4)       # stopped part way through the second copy
        self.assertEqual(L.sheets_for(0, 5, "double"), 0)


class EndOfJob(unittest.TestCase):
    """wait_for_cups_job with a 4-page double-sided job: the printer counts 4 sides on 2 sheets."""

    def run_job(self, verdict, online=(True, "Online"), job_stays_queued=False, panel="Ready"):
        doc = FakeDoc()
        L._sheet_check_locks.clear()
        L.sheet_check_lock(PRINTER).acquire()
        L.active_jobs.add(doc.id)
        state = {"cancelled": False}

        def run(cmd, *a, **k):
            if cmd[0] == "cancel":
                state["cancelled"] = True
            queued = job_stays_queued and not state["cancelled"]
            out = ""
            if cmd[0] == "lpstat" and "not-completed" in cmd:
                out = f"{PRINTER}-9 pi 1 now" if queued else ""
            elif cmd[0] == "lpstat" and "completed" in cmd:
                out = f"{PRINTER}-9 pi 1 now"
            return subprocess.CompletedProcess(cmd, 0, stdout=out, stderr="")

        def status_update(ref, status, data, *a, **k):  # MIMO 1.0 writes the final status through this helper
            ref.update({"status": status, **data})
            return True

        info = {"pagecount": 104, "display": panel, "status_code": 40000, "online": True}
        with mock.patch.object(L.subprocess, "run", run), \
             mock.patch.object(L.time, "sleep", lambda s: None), \
             mock.patch.object(L, "is_printer_online", return_value=online), \
             mock.patch.object(L, "verify_sheets_printed", return_value=verdict) as verify, \
             mock.patch.object(L, "read_printer_status", return_value=info), \
             mock.patch.object(L, "publish_printer_health") as publish, \
             mock.patch.object(L, "record_duplex_saving") as saving, \
             mock.patch.object(L, "mark_paper_out") as paper_out, \
             mock.patch.object(L, "report_print_failure") as report, \
             mock.patch.object(L, "safe_status_update", status_update, create=True), \
             mock.patch.object(L, "firestore", mock.Mock(SERVER_TIMESTAMP="TS")):
            L.wait_for_cups_job(f"{PRINTER}-9", doc, 60, PRINTER, 4, 1,
                                {"count_before": 100, "expected_min": 4, "expected": 4,
                                 "progress_total": 2}, double_sided="double")
        completed = [u for u in doc.updates if u.get("status") == "completed"]
        return mock.Mock(doc=doc, completed=completed, report=report, verify=verify, saving=saving,
                         publish=publish, paper_out=paper_out, cancelled=state["cancelled"])

    def test_double_sided_job_records_two_sheets_not_four(self):
        r = self.run_job(("ok", 4))
        r.report.assert_not_called()
        self.assertEqual(r.completed[-1]["paperSheetsUsed"], 2)
        r.saving.assert_called_once_with(PRINTER, 4, 2)
        r.publish.assert_called()

    def test_alert_after_everything_printed_does_not_refund(self):
        alert = (False, f"Printer {PRINTER} is out of paper. Please add paper to the tray.")
        r = self.run_job(("ok", 4), online=alert, job_stays_queued=True)
        self.assertTrue(r.cancelled)
        r.verify.assert_called_once()
        r.report.assert_not_called()
        self.assertTrue(r.completed)
        r.paper_out.assert_called_once()

    def test_alert_with_missing_pages_refunds_and_records_the_count(self):
        alert = (False, f"Printer {PRINTER} is out of paper. Please add paper to the tray.")
        r = self.run_job(("short", 2), online=alert, job_stays_queued=True, panel="No Paper T1")
        r.verify.assert_called_once()
        r.report.assert_called_once()
        self.assertFalse(r.completed)
        self.assertIn({"printedPages": 2, "expectedPages": 4}, r.doc.updates)
        r.saving.assert_called_once_with(PRINTER, 2, 1)

    def test_alert_and_unreadable_counter_still_refunds(self):
        r = self.run_job(("unknown", None), online=(False, "Printer is physically off or disconnected"),
                         job_stays_queued=True)
        r.report.assert_called_once()
        self.assertFalse(r.completed)


class PaperState(unittest.TestCase):
    def test_empty_tray_message_is_published(self):
        db = mock.MagicMock()
        kiosk, key = ("CV-001", "CV-001") if CV001 else ("SV-002", "SV-002-BW")
        with mock.patch.object(L, "db", db), mock.patch.object(L, "KIOSK_ID", kiosk):
            L.publish_printer_health(PRINTER, {"display": "No Paper T1", "pagecount": 5})
        payload = db.collection.return_value.document.return_value.set.call_args[0][0]
        self.assertTrue(payload[key]["paperOut"])


if __name__ == "__main__":
    unittest.main()
