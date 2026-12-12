#!/usr/bin/env python3
"""Turn a kiosk monitor on or off remotely, without pressing its power button.

Path: this computer -> Tailscale -> SSH -> Pi. The ops Mac goes through its userspace daemon
(SOCKS5 localhost:1055) when that is running; otherwise it connects directly (e.g. Windows).
On Windows use monitor-on.bat / monitor-off.bat.
On the Pi it:
  1. loads i2c-dev (and makes it load at every boot) so the HDMI DDC/CI bus is usable,
  2. installs ddcutil if it is missing,
  3. re-sends the HDMI signal (wlr-randr off/on) to wake a monitor sitting in "no signal" standby,
  4. sends the DDC/CI "power on" command (VCP 0xD6 = 0x01) to the monitor,
  5. reports what it sees.

Credentials come from the git-ignored scripts/pi-ops/pi-hosts.env (PI_<ID>_HOST/USER/PASSWORD).

    python scripts/pi-ops/monitor_on.py            # SV-003 (MIMO 3.0)
    python scripts/pi-ops/monitor_on.py SV-002
    python scripts/pi-ops/monitor_on.py --status   # read-only: change nothing
    python scripts/pi-ops/monitor_on.py --off      # screen off (refused while a print is queued)

--off only stops the HDMI signal, so the monitor goes to "no signal" standby. It deliberately sends no
DDC/CI standby: the Acer UT222Q then ignored the normal power-on command. It saves the resolution on the Pi so that turning it on again restores it.
"""
import argparse
import shlex
import socket
import sys
import warnings
from pathlib import Path

warnings.filterwarnings("ignore")
try:
    import paramiko
except ImportError:
    sys.exit("paramiko is missing: pip install -r scripts/pi-ops/requirements.txt")

ENV_FILE = Path(__file__).resolve().parent / "pi-hosts.env"
SOCKS = ("localhost", 1055)
WAYLAND = "export XDG_RUNTIME_DIR=/run/user/$(id -u) WAYLAND_DISPLAY=wayland-0;"
MODE_FILE = "$HOME/.mimo-monitor-mode"
DEFAULT_MODE = "1920x1080@60.000000Hz"
CURRENT_MODE = WAYLAND + "wlr-randr | awk '/current/ {print $1\"@\"$3\"Hz\"; exit}'"


def load_env():
    if not ENV_FILE.exists():
        sys.exit(f"{ENV_FILE} not found (copy pi-hosts.example.env and fill it in)")
    env = {}
    for line in ENV_FILE.read_text().splitlines():
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            k, v = line.split("=", 1)
            env[k.strip()] = v.strip().strip("'\"")
    return env


def connect(kiosk):
    env = load_env()
    key = "PI_" + kiosk.replace("-", "") + "_"
    try:
        host, user, pw = env[key + "HOST"], env[key + "USER"], env[key + "PASSWORD"]
    except KeyError as e:
        sys.exit(f"{e.args[0]} is not set in {ENV_FILE}")
    try:
        socket.create_connection(SOCKS, timeout=3).close()
        sock = paramiko.ProxyCommand(f"nc -X 5 -x {SOCKS[0]}:{SOCKS[1]} {host} 22")
    except OSError:
        sock = None  # no userspace proxy: the normal Tailscale app routes to the Pi directly
    c = paramiko.SSHClient()
    c.set_missing_host_key_policy(paramiko.WarningPolicy())
    try:
        c.connect(host, username=user, password=pw, timeout=20, allow_agent=False, look_for_keys=False, sock=sock)
    except (OSError, paramiko.SSHException) as e:
        sys.exit(f"Could not reach {kiosk}: {e}\n"
                 "Check that Tailscale is signed in to the MIMO network and that the Pi is online.\n"
                 "On the ops Mac, start the userspace proxy:\n"
                 "  tailscaled --tun=userspace-networking --socks5-server=localhost:1055 "
                 "--state=$HOME/.tailscale-mimo/tailscaled.state --socket=/tmp/mimo-ts.sock --port=0")
    return c, pw


def run(c, cmd, timeout=300):
    _, o, e = c.exec_command(cmd, timeout=timeout)
    out = o.read().decode(errors="replace") + e.read().decode(errors="replace")
    return o.channel.recv_exit_status(), out.strip()


def screen_off(c, output, force):
    _, jobs = run(c, "lpstat -o")
    if jobs and not force:
        print("✗ Not turned off: a print job is queued (use --force to override):\n" + jobs)
        return 3
    _, mode = run(c, CURRENT_MODE)
    if mode:
        run(c, f"echo {shlex.quote(mode)} > {MODE_FILE}")
    rc, out = run(c, WAYLAND + f"wlr-randr --output {output} --off")
    if rc != 0:
        print(f"✗ Could not stop the HDMI signal: {out[-300:]}")
        return 1
    _, state = run(c, WAYLAND + "wlr-randr | grep -m1 Enabled")
    _, svc = run(c, "sleep 8; systemctl is-active mimo-kiosk.service")
    _, later = run(c, WAYLAND + "wlr-randr | grep -m1 Enabled")
    print(f"• HDMI signal on {output} stopped | {state.strip()} | after 8s: {later.strip()} | kiosk service: {svc}")
    c.close()
    return 0


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("kiosk", nargs="?", default="SV-003")
    mode_group = ap.add_mutually_exclusive_group()
    mode_group.add_argument("--status", action="store_true", help="only report, change nothing")
    mode_group.add_argument("--off", action="store_true", help="turn the screen off")
    ap.add_argument("--force", action="store_true", help="with --off: even if a print job is queued")
    a = ap.parse_args()
    kiosk = a.kiosk.upper()

    c, pw = connect(kiosk)
    sudo = f"echo {shlex.quote(pw)} | sudo -S -p '' "
    print(f"Connected to {kiosk} ({run(c, 'hostname')[1]}) over Tailscale")

    # Connected HDMI connector, e.g. /sys/class/drm/card1-HDMI-A-1, and its DDC i2c bus
    _, conn = run(c, 'for d in /sys/class/drm/card*-HDMI-A-*; do [ "$(cat $d/status)" = connected ] && echo $d; done | head -1')
    if not conn:
        print("✗ No monitor detected on any HDMI port: check the HDMI cable and the monitor's power lead.")
        return 2
    output = conn.split("-", 1)[1]  # HDMI-A-1
    _, bus = run(c, f"basename $(readlink -f {conn}/ddc) | sed 's/i2c-//'")
    _, dpms = run(c, f"cat {conn}/dpms")
    print(f"• Monitor cable: connected on {output} | Pi output: {dpms} | DDC bus: i2c-{bus}")

    if a.off:
        return screen_off(c, output, a.force)

    if not a.status:
        # 1. i2c-dev now and at every boot
        run(c, sudo + "modprobe i2c-dev")
        run(c, sudo + "sh -c 'grep -qx i2c-dev /etc/modules-load.d/i2c-dev.conf 2>/dev/null || echo i2c-dev > /etc/modules-load.d/i2c-dev.conf'")
        # 2. ddcutil (one time)
        if run(c, "command -v ddcutil")[0] != 0:
            print("• Installing ddcutil (one time)…")
            rc, out = run(c, sudo + "DEBIAN_FRONTEND=noninteractive apt-get install -y -q ddcutil", timeout=600)
            if rc != 0:
                print("✗ ddcutil install failed:\n" + out[-800:])

    if not a.status:
        # 3. re-send the HDMI signal first: a monitor in standby ignores DDC until it has a signal.
        # It may not answer with its ID afterwards, and the Pi would then fall back to 1024x768,
        # so remember the current mode (after --off there is none: use the one saved then).
        _, mode = run(c, CURRENT_MODE)
        mode = mode or run(c, f"cat {MODE_FILE} 2>/dev/null")[1] or DEFAULT_MODE
        run(c, WAYLAND + f"wlr-randr --output {output} --off; sleep 2; wlr-randr --output {output} --on")
        rc, out = run(c, WAYLAND + f"sleep 2; wlr-randr --output {output} --custom-mode {shlex.quote(mode)}")
        if rc != 0:
            print(f"✗ Could not restore {mode}: {out[-300:]}")
        print(f"• Re-sent HDMI signal on {output} (mode: {mode})")

    has_ddc = run(c, "command -v ddcutil")[0] == 0
    ddc_ok = False
    if not has_ddc:
        print("• ddcutil not installed (run without --status to install it)")
    elif not a.status:
        # 4. DDC/CI power on (D6 = 01); the monitor can take a few seconds to start listening
        # Write without ddcutil's preliminary checks: they fail on a monitor that is still waking up.
        for _attempt in range(3):
            rc, out = run(c, "sleep 3; " + sudo + f"ddcutil --bus {bus} --skip-ddc-checks --noverify setvcp D6 01")
            ddc_ok = rc == 0
            if ddc_ok:
                break
        print("• Sent DDC/CI power-on: " + ("OK" if ddc_ok else "monitor did not accept it\n  " + out[-300:]))

    # 5. final state
    _, dpms = run(c, f"cat {conn}/dpms")
    print(f"• Pi output now: {dpms}")
    if has_ddc:
        rc, _ = run(c, sudo + f"ddcutil --bus {bus} getvcp 10 --brief")
        print("• Monitor answering on DDC/CI: " + ("yes" if rc == 0 else "no"))
    _, svc = run(c, "systemctl is-active mimo-kiosk.service")
    print(f"• Kiosk display service: {svc}")
    if has_ddc and not ddc_ok and not a.status:
        print("\nThe monitor did not answer DDC/CI. Turn DDC/CI on in the monitor's own menu "
              "(Acer: Menu → System/Other → DDC/CI → On), then run this again.")
    c.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
