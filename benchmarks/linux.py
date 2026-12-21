"""Offline production smoke for the Codex Debian image. Run inside Xvfb."""
import os
from pathlib import Path
import signal
import subprocess
import tempfile
import time

import psutil

binary = Path("src-tauri/target/release/visual-knowledge-manager")
lib = Path("/usr/lib/x86_64-linux-gnu")
webkit = Path(os.environ["VKM_DEPS"]) / lib.relative_to("/") / "webkit2gtk-4.1"
args = ["bwrap", "--unshare-net", "--ro-bind", "/", "/", "--dev-bind", "/dev",
        "/dev", "--bind", "/tmp", "/tmp"]
if webkit.exists():
    args.extend(["--overlay-src", lib, "--tmp-overlay", lib, "--ro-bind",
                 webkit, lib / webkit.name])


def snapshot(root):
    processes = [root, *root.children(recursive=True)]
    ticks = rss = 0
    for proc in processes:
        usage = proc.cpu_times()
        ticks += usage.user + usage.system
        rss += proc.memory_info().rss
    return ticks, rss


def screen(path, expected):
    subprocess.run(["import", "-window", "root", path], check=True)
    text = subprocess.check_output(["tesseract", path, "stdout"], text=True)
    if expected not in text:
        raise RuntimeError(text)


with tempfile.TemporaryDirectory(dir="/tmp") as folder:
    data = Path(folder)
    os.environ.update(XDG_DATA_HOME=folder, XDG_CACHE_HOME=folder,
                      WEBKIT_DISABLE_DMABUF_RENDERER="1")
    start = time.monotonic()
    app = subprocess.Popen([*args, binary], start_new_session=True)
    try:
        db = data / "com.solodevabu.visualknowledgemanager/workspace.sqlite3"
        while not db.exists() or not db.stat().st_size:
            if app.poll() is not None or time.monotonic() - start > 30:
                raise RuntimeError("Native initialization failed")
            time.sleep(.01)
        print("Launch to nonempty DB (ms)", round(1000 * (time.monotonic() - start)))
        print("Binary bytes", binary.stat().st_size)
        time.sleep(4)
        screen(data / "shell.png", "Your workspace")
        root = psutil.Process(app.pid)
        before, _ = snapshot(root)
        start = time.monotonic()
        time.sleep(15)
        after, rss = snapshot(root)
        print("Idle CPU (% of one core)", 100 * (after - before) / (time.monotonic() - start))
        print("Process tree RSS (MiB)", rss / 2**20)
        print("Process tree PSS (MiB)", sum(p.memory_full_info().pss for p in [root, *root.children(recursive=True)]) / 2**20)
        subprocess.run(["xdotool", "mousemove", "95", "180", "click", "1"], check=True)
        time.sleep(1)
        screen(data / "settings.png", "Appearance")
    finally:
        if app.poll() is None:
            os.killpg(app.pid, signal.SIGTERM)
        app.wait(timeout=10)
