---
name: monitor-on
description: Turn a MIMO kiosk monitor on remotely without pressing its power button (DDC/CI power-on + HDMI re-signal over Tailscale SSH). Use when the user says the kiosk screen is off/black/dark, "turn the screen/monitor on", or wants to check the monitor's power state. Defaults to MIMO 3.0 (SV-003).
---

# /monitor-on

Wakes the kiosk monitor from the Pi, so nobody has to press the monitor's power button.

## How it works
Mac → Tailscale (userspace daemon, SOCKS5 `127.0.0.1:1055`, socket `/tmp/mimo-ts.sock`) → SSH → Pi, then on the Pi:
1. `modprobe i2c-dev` (plus `/etc/modules-load.d/i2c-dev.conf` so it loads at every boot): exposes the HDMI DDC/CI bus.
2. Installs `ddcutil` the first time.
3. `wlr-randr --output HDMI-A-x --off/--on`: re-sends the HDMI signal to wake a monitor in "no signal" standby.
4. `ddcutil --bus <N> --skip-ddc-checks --noverify setvcp D6 01`: the DDC/CI "power on" command, sent after the signal is back.
5. Reports the HDMI status, the monitor's DDC power state and `mimo-kiosk.service`.

The script restores the previous resolution (or the one saved by `/monitor-off`) after step 3: without that, a monitor that does not answer with its ID leaves the Pi at 1024x768.

## Steps
1. Check the Tailscale proxy: `tailscale --socket=/tmp/mimo-ts.sock status` (the Pi `mimo3` must not say offline). If the daemon is down, start it in the background:
   `tailscaled --tun=userspace-networking --socks5-server=127.0.0.1:1055 --state=$HOME/.tailscale-mimo/tailscaled.state --socket=/tmp/mimo-ts.sock --port=0`
2. Run with a Python that has paramiko (`pip install -r scripts/pi-ops/requirements.txt`, or a venv in the scratchpad):
   ```bash
   python scripts/pi-ops/monitor_on.py            # SV-003, MIMO 3.0 (default)
   python scripts/pi-ops/monitor_on.py SV-002     # another kiosk
   python scripts/pi-ops/monitor_on.py --status   # read-only check, changes nothing
   ```
   Credentials come from the git-ignored `scripts/pi-ops/pi-hosts.env` (`PI_SV003_HOST/USER/PASSWORD`). Never print them.
3. Report in plain words: cable connected?, did the monitor accept power-on?, is the kiosk service active?

## If the monitor does not answer DDC/CI
- DDC/CI must be **On** in the monitor's own menu (Acer UT222Q: Menu → System/Other → DDC/CI). Ask the user to enable it once, then run again.
- If the monitor has no mains power (switched off at the wall), software cannot help: say so.
- "No monitor detected" means the HDMI cable or the monitor's power lead is out.

## Rules
- The first run on a Pi installs a package and adds a boot module: mention it in the report.
- Do not restart the listener or reboot the Pi as part of this skill.
- Do not change the kiosk UI (kiosk design is frozen).
