---
name: monitor-off
description: Turn a MIMO kiosk screen off remotely without pressing the monitor's power button (stops the HDMI signal over Tailscale SSH). Use only when the user asks to turn the kiosk screen/monitor off or blank it. Defaults to MIMO 3.0 (SV-003). Turn it back on with /monitor-on.
---

# /monitor-off

Stops the Pi's HDMI signal, so the monitor goes to "no signal" standby. The Pi, the kiosk page and the print listener keep running.

## Steps
1. Check the Tailscale proxy as in `.claude/skills/monitor-on/SKILL.md`.
2. Run (Python with paramiko):
   ```bash
   python scripts/pi-ops/monitor_on.py --off            # SV-003 (default)
   python scripts/pi-ops/monitor_on.py SV-002 --off     # another kiosk
   ```
3. Report whether the signal stopped, and remind the user that `/monitor-on` brings it back.

## Rules
- Only when the user asks: customers see a dark kiosk and **touching the screen does not wake it**.
- The script refuses while a print job is queued. Use `--force` only if the user says so after being told.
- A Pi reboot, a power cut or a kiosk service restart turns the screen on again.
- Do not add a DDC/CI standby command (`setvcp D6 04`) here: on the Acer UT222Q the monitor then stopped answering the normal power-on command.
