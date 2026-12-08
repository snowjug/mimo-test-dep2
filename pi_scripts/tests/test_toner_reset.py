import os
import sys
import time
import unittest
from datetime import datetime, timedelta, timezone
from unittest import mock

TESTS_DIR = os.path.dirname(os.path.abspath(__file__))
if TESTS_DIR not in sys.path:
    sys.path.insert(0, TESTS_DIR)

from test_listener_inputs import _load_listener  # noqa: E402


class FakeClock:
    def __init__(self):
        self.t = 1000.0

    def time(self):
        return self.t

    def sleep(self, sec):
        self.t += sec


class FakeRef:
    def __init__(self):
        self.updates = []

    def update(self, data, **kwargs):
        self.updates.append(data)


class TonerResetCommandTests(unittest.TestCase):
    def setUp(self):
        self.L = _load_listener()
        self.L._toner_resets_started.clear()
        self.L._drum_resets_started.clear()

    def test_ignores_other_actions_or_non_pending_status(self):
        ref = FakeRef()
        self.assertEqual(self.L.handle_toner_reset_command({"action": "reboot", "status": "pending"}, ref=ref), "ignored")
        self.assertEqual(self.L.handle_toner_reset_command({"action": "reset_toner", "status": "done"}, ref=ref), "ignored")
        self.assertEqual(ref.updates, [])

    def test_expires_stale_command_without_touching_printer(self):
        ref = FakeRef()
        now = datetime(2026, 11, 30, 10, 30, tzinfo=timezone.utc)
        cmd = {
            "action": "reset_toner",
            "status": "pending",
            "commandId": "exp1",
            "requestedAt": now - timedelta(minutes=20),
        }
        pjl = mock.Mock()
        status = self.L.handle_toner_reset_command(cmd, ref=ref, pjl_fn=pjl, now=now)
        self.assertEqual(status, "expired")
        self.assertEqual(ref.updates[-1]["status"], "expired")
        pjl.assert_not_called()

    def test_waits_for_active_print_to_finish_then_resets_cleanly(self):
        ref = FakeRef()
        clock = FakeClock()
        # Busy on first two checks, then idle
        idle_seq = mock.Mock(side_effect=[False, False, True])
        pjl_mock = mock.Mock(return_value="@PJL INFO STATUS\r\nDISPLAY=\"Ready\"\r\n")
        heal_mock = mock.Mock()
        status_mock = mock.Mock(return_value={"pagecount": 5960, "display": "Ready", "status_code": 10001, "online": True})
        publish_mock = mock.Mock()
        report_mock = mock.Mock(return_value=True)

        cmd = {"action": "reset_toner", "status": "pending", "commandId": "ok1", "printerKey": "SV-002-BW"}
        with mock.patch.multiple(self.L, KIOSK_ID="SV-002", BW_PRINTER_NAME="Brother_HL_L2440DW_series"), \
             mock.patch.object(self.L, "cancel_stale_cups_jobs_for_printer"):
            res = self.L.handle_toner_reset_command(
                cmd, ref=ref, clock=clock, idle=idle_seq,
                pjl_fn=pjl_mock, heal_fn=heal_mock, status_fn=status_mock,
                publish_fn=publish_mock, report_fn=report_mock,
            )

        self.assertEqual(res, "done")
        statuses = [u["status"] for u in ref.updates]
        self.assertEqual(statuses, ["waiting_idle", "resetting_toner", "done"])
        pjl_mock.assert_called_once()
        self.assertIn(b"@PJL RESET", pjl_mock.call_args.kwargs["query"])
        heal_mock.assert_called_once_with("Brother_HL_L2440DW_series")
        publish_mock.assert_called_once()
        report_mock.assert_called_once()
        self.assertEqual(report_mock.call_args.args[0]["supplyState"], "ok")

    def test_aborts_safely_if_printer_stays_busy_past_deadline(self):
        ref = FakeRef()
        clock = FakeClock()
        pjl_mock = mock.Mock()
        report_mock = mock.Mock(return_value=True)
        cmd = {"action": "reset_toner", "status": "pending", "commandId": "busy1", "printerKey": "SV-002-BW"}

        with mock.patch.multiple(self.L, KIOSK_ID="SV-002", BW_PRINTER_NAME="Brother_HL_L2440DW_series"):
            res = self.L.handle_toner_reset_command(
                cmd, ref=ref, clock=clock, idle=lambda: False, pjl_fn=pjl_mock, report_fn=report_mock
            )

        self.assertEqual(res, "failed")
        pjl_mock.assert_not_called()
        self.assertEqual(ref.updates[-1]["status"], "failed")
        self.assertEqual(report_mock.call_args.args[0]["status"], "failed")

    def test_preserves_honest_empty_lockout_and_does_not_overwrite_low_display(self):
        ref = FakeRef()
        clock = FakeClock()
        publish_mock = mock.Mock()
        report_mock = mock.Mock(return_value=True)

        # Case 1: Physical "Replace Toner" empty lockout -> must publish empty honestly
        cmd_empty = {"action": "reset_toner", "status": "pending", "commandId": "empty1", "printerKey": "SV-002-BW"}
        with mock.patch.multiple(self.L, KIOSK_ID="SV-002", BW_PRINTER_NAME="Brother_HL_L2440DW_series"), \
             mock.patch.object(self.L, "cancel_stale_cups_jobs_for_printer"):
            self.L.handle_toner_reset_command(
                cmd_empty, ref=ref, clock=clock, idle=lambda: True,
                pjl_fn=mock.Mock(), heal_fn=mock.Mock(),
                status_fn=lambda _: {"pagecount": 5960, "display": "Replace Toner"},
                publish_fn=publish_mock, report_fn=report_mock,
            )
        publish_mock.assert_called_once()
        self.assertEqual(report_mock.call_args.args[0]["supplyState"], "empty")

        # Case 2: Firmware still reads "Toner Low" -> do not overwrite dashboard back to 20
        publish_mock.reset_mock()
        cmd_low = {"action": "reset_toner", "status": "pending", "commandId": "low1", "printerKey": "SV-002-BW"}
        with mock.patch.multiple(self.L, KIOSK_ID="SV-002", BW_PRINTER_NAME="Brother_HL_L2440DW_series"), \
             mock.patch.object(self.L, "cancel_stale_cups_jobs_for_printer"):
            self.L.handle_toner_reset_command(
                cmd_low, ref=FakeRef(), clock=clock, idle=lambda: True,
                pjl_fn=mock.Mock(), heal_fn=mock.Mock(),
                status_fn=lambda _: {"pagecount": 5960, "display": "Toner Low"},
                publish_fn=publish_mock, report_fn=report_mock,
            )
        publish_mock.assert_not_called()
        self.assertEqual(report_mock.call_args.args[0]["supplyState"], "low")

    def test_deduplicates_repeat_command_id(self):
        ref = FakeRef()
        clock = FakeClock()
        cmd = {"action": "reset_toner", "status": "pending", "commandId": "dup1"}
        with mock.patch.multiple(self.L, KIOSK_ID="SV-002", BW_PRINTER_NAME="Brother_HL_L2440DW_series"), \
             mock.patch.object(self.L, "cancel_stale_cups_jobs_for_printer"):
            first = self.L.handle_toner_reset_command(
                cmd, ref=ref, clock=clock, idle=lambda: True, pjl_fn=mock.Mock(),
                heal_fn=mock.Mock(), status_fn=lambda _: None, publish_fn=mock.Mock(), report_fn=mock.Mock(),
            )
            second = self.L.handle_toner_reset_command(
                cmd, ref=ref, clock=clock, idle=lambda: True, pjl_fn=mock.Mock(),
                heal_fn=mock.Mock(), status_fn=lambda _: None, publish_fn=mock.Mock(), report_fn=mock.Mock(),
            )
        self.assertEqual(first, "done")
        self.assertEqual(second, "ignored")

    def test_drum_reset_waits_for_idle_executes_pjl_and_reports_to_drum_endpoint(self):
        ref = FakeRef()
        clock = FakeClock()
        idle_seq = mock.Mock(side_effect=[False, True])
        pjl_mock = mock.Mock(return_value="@PJL INFO STATUS\r\nDISPLAY=\"Ready\"\r\n")
        heal_mock = mock.Mock()
        status_mock = mock.Mock(return_value={"pagecount": 12101, "display": "Ready", "status_code": 10001, "online": True})
        publish_mock = mock.Mock()
        report_mock = mock.Mock(return_value=True)

        cmd = {"action": "reset_drum", "status": "pending", "commandId": "drum_ok1", "printerKey": "SV-002-BW"}
        with mock.patch.multiple(self.L, KIOSK_ID="SV-002", BW_PRINTER_NAME="Brother_HL_L2440DW_series"), \
             mock.patch.object(self.L, "cancel_stale_cups_jobs_for_printer"):
            res = self.L.handle_drum_reset_command(
                cmd, ref=ref, clock=clock, idle=idle_seq,
                pjl_fn=pjl_mock, heal_fn=heal_mock, status_fn=status_mock,
                publish_fn=publish_mock, report_fn=report_mock,
            )

        self.assertEqual(res, "done")
        self.assertEqual([u["status"] for u in ref.updates], ["waiting_idle", "resetting_drum", "done"])
        pjl_mock.assert_called_once()
        heal_mock.assert_called_once_with("Brother_HL_L2440DW_series")
        publish_mock.assert_called_once()
        self.assertEqual(report_mock.call_args.args[0]["supplyState"], "ok")

        # Duplicate commandId is ignored, and busy abort stays safe
        self.assertEqual(self.L.handle_drum_reset_command(cmd, ref=ref), "ignored")
        busy_cmd = {"action": "reset_drum", "status": "pending", "commandId": "drum_busy"}
        with mock.patch.multiple(self.L, KIOSK_ID="SV-002", BW_PRINTER_NAME="Brother_HL_L2440DW_series"):
            self.assertEqual(
                self.L.handle_drum_reset_command(busy_cmd, ref=FakeRef(), clock=FakeClock(), idle=lambda: False, pjl_fn=mock.Mock(), report_fn=mock.Mock()),
                "failed",
            )


if __name__ == "__main__":
    unittest.main()
