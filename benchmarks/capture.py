"""Native Linux smoke. Run inside an isolated xvfb-run + dbus-run-session.

Uses the optimized desktop binary, a second Tk application for real X11 focus
and clipboard ownership, and disposable storage. No webview instrumentation.
"""
import ctypes
import os
from pathlib import Path
import signal
import sqlite3
import statistics
import subprocess
import sys
import tempfile
import time

from PIL import ImageGrab
import psutil

binary = Path(os.getenv("VKM_BINARY", "src-tauri/target/release/visual-knowledge-manager"))
lib = Path("/usr/lib/x86_64-linux-gnu")
webkit = Path(os.environ["VKM_DEPS"]) / lib.relative_to("/") / "webkit2gtk-4.1"
args = ["bwrap", "--unshare-net", "--ro-bind", "/", "/", "--dev-bind", "/dev",
        "/dev", "--bind", "/tmp", "/tmp"]
if webkit.exists():
    args.extend(["--overlay-src", lib, "--tmp-overlay", lib, "--ro-bind",
                 webkit, lib / webkit.name])

clock = time.monotonic


def elapsed(start):
    return round((clock() - start) * 1000, 1)


def xdo(*args):
    return subprocess.check_output(["xdotool", *args], text=True).strip()


def lookup(name, visible=True):
    params = ["--onlyvisible"] if visible else []
    try:
        return xdo("search", *params, "--name", "^" + name + "$").splitlines()[0]
    except (subprocess.CalledProcessError, IndexError):
        return None


def wait(check):
    end = clock() + 30
    while clock() < end:
        found = check()
        if found:
            return found
        time.sleep(.01)
    raise RuntimeError(f"Timeout at {check}")


def resource(root, label):
    ps = [root, *root.children(recursive=True)]
    rss = sum(p.memory_info().rss for p in ps)
    pss = sum(p.memory_full_info().pss for p in ps)
    ticks = sum(sum(p.cpu_times()[:2]) for p in ps)
    print(label, "processes", len(ps), "summed RSS / PSS MiB", round(rss / 2**20, 1),
          round(pss / 2**20, 1))
    return ticks


def geometry(window):
    info = dict(line.split("=") for line in xdo("getwindowgeometry", "--shell", window).splitlines())
    return tuple(int(info[k]) for k in ("X", "Y", "WIDTH", "HEIGHT"))


def workspace_painted(window):
    # The enabled palette and green Create button are below the header,
    # outside the sidebar. A mapped but blank window cannot satisfy this.
    x, y, w, h = geometry(window)
    if w <= 244 or h <= 40:
        return False
    image = ImageGrab.grab(bbox=(x + 244, y + 40, x + w, y + h), xdisplay="")
    return sum(n for n, (r, g, b) in image.getcolors(w * h)
               if g - r > 20 and g > b) > 3000


def trigger(other):
    xdo("windowfocus", "--sync", other)
    assert xdo("getwindowfocus", "-f") == other
    start = clock()
    xdo("key", "--delay", "2", "ctrl+shift+space")
    capture = wait(lambda: lookup("Quick capture"))
    mapped = elapsed(start)
    x, y, w, h = geometry(capture)
    # Green Save button painted in the lower right.
    def painted():
        image = ImageGrab.grab(bbox=(x + w - 160, y + h - 64, x + w, y + h), xdisplay="")
        return sum(count for count, (r, g, b) in image.getcolors(10240)
                   if g - r > 25 and g > b) >= 300

    wait(painted)
    first_paint = elapsed(start)
    # No window manager in Xvfb. Explicitly direct subsequent keystrokes.
    xdo("windowfocus", "--sync", capture)
    return capture, mapped, first_paint


def dismiss():
    xdo("key", "Escape")
    wait(lambda: not lookup("Quick capture"))


def quit_window(window):
    # Ask GTK to close normally without a window manager.
    x11 = ctypes.CDLL("libX11.so.6")
    x11.XOpenDisplay.restype = ctypes.c_void_p
    display = ctypes.c_void_p(x11.XOpenDisplay(None))
    event = (ctypes.c_long * 24)()
    event[0] = 33  # XClientMessageEvent
    event[3] = display.value
    event[4] = int(window)
    event[5] = x11.XInternAtom(display, b"WM_PROTOCOLS", 0)
    event[6] = 32
    event[7] = x11.XInternAtom(display, b"WM_DELETE_WINDOW", 0)
    x11.XSendEvent(display, int(window), 0, 0, ctypes.byref(event))
    x11.XCloseDisplay(display)


with tempfile.TemporaryDirectory(dir="/tmp") as folder:
    data = Path(folder)
    os.environ.update(XDG_DATA_HOME=folder, XDG_CACHE_HOME=folder, XDG_CONFIG_HOME=folder,
                      WEBKIT_DISABLE_DMABUF_RENDERER="1")
    external = subprocess.Popen([sys.executable, "-c", """
import tkinter as tk
app = tk.Tk()
app.title("Capture fixture")
app.geometry("180x70+0+0")
app.clipboard_clear()
app.clipboard_append("Track the spring tide at noon.")
app.mainloop()
"""])
    start = clock()
    app = subprocess.Popen([*args, binary], start_new_session=True)
    try:
        db = data / "com.solodevabu.visualknowledgemanager/workspace.sqlite3"
        wait(lambda: db.exists() and db.stat().st_size)
        print("DB opened ms", elapsed(start))
        main = wait(lambda: lookup("Visual Knowledge Manager"))
        print("Main mapped ms", elapsed(start))
        wait(lambda: workspace_painted(main))
        print("Fresh profile workspace paint ms", elapsed(start))
        other = wait(lambda: lookup("Capture fixture"))
        time.sleep(2)
        conn = sqlite3.connect(db)
        with conn:
            conn.execute("INSERT INTO workspaces(id,title,created_at,updated_at,revision) "
                         "VALUES(lower(hex(randomblob(16))), 'Coastal research', 1,1,1)")
        root = psutil.Process(app.pid)
        ticks = resource(root, "Before capture")
        start = clock()
        time.sleep(10)
        print("Idle CPU %", round((resource(root, "Idle") - ticks) * 100 / (clock() - start), 2))
        capture, mapped, paint = trigger(other)
        print("Cold map / Save paint ms", mapped, paint)
        time.sleep(.25)
        xdo("key", "ctrl+v")
        time.sleep(.35)
        if "CAPTURE_SCREENSHOT" in os.environ:
            subprocess.run(["import", "-window", capture, os.environ["CAPTURE_SCREENSHOT"]], check=True)
        start = clock()
        xdo("key", "ctrl+Return")
        wait(lambda: not lookup("Quick capture"))
        assert conn.execute("SELECT content FROM items").fetchall() == [("Track the spring tide at noon.",)]
        print("Clipboard paste committed, save to hidden ms", elapsed(start))
        times = []
        for index in range(12):
            window, mapped, paint = trigger(other)
            assert window == capture
            times.append((mapped, paint))
            # Let the synthetic focus event propagate before sending Escape.
            time.sleep(.2)
            if index % 2:
                xdo("key", "Tab")
                dismiss()
            else:
                xdo("type", f"Field note {index}")
                xdo("key", "ctrl+Return")
                wait(lambda: not lookup("Quick capture"))
            time.sleep(.1)
        assert conn.execute("SELECT count(*) FROM items").fetchone() == (7,)
        print("12 warm opens, median map / Save paint ms",
              *(statistics.median(values) for values in zip(*times)))
        print("Warm open max ms", max(paint for _, paint in times))
        resource(root, "Warm hidden")
        time.sleep(22)
        assert not lookup("Quick capture", False)
        resource(root, "After retirement")
        for i in range(int(os.environ.get("VKM_CAPTURE_RECREATIONS", "0"))):
            _, mapped, paint = trigger(other)
            print("Recreated", i + 1, "map / Save paint ms", mapped, paint)
            time.sleep(.2)
            dismiss()
            wait(lambda: not lookup("Quick capture", False))
            resource(root, f"Retired {i + 1}")
        assert conn.execute("SELECT count(*) FROM items").fetchone() == (7,)
        conn.close()
        xdo("windowsize", main, "850", "620", "windowmove", main, "78", "46")
        expected = (78, 46, 850, 620)
        wait(lambda: geometry(main) == expected)
        time.sleep(.5)
        start = clock()
        quit_window(main)
        assert app.wait(timeout=10) == 0
        print("Main close to normal shutdown ms", elapsed(start))
        wait(lambda: not lookup("Visual Knowledge Manager"))
        start = clock()
        app = subprocess.Popen([*args, binary], start_new_session=True)
        main = wait(lambda: lookup("Visual Knowledge Manager"))
        wait(lambda: workspace_painted(main))
        print("Restored workspace paint ms", elapsed(start))
        assert geometry(main) == expected
        quit_window(main)
        assert app.wait(timeout=10) == 0
    except Exception:
        ImageGrab.grab(xdisplay="").save(data / "failed.png")
        subprocess.run(["tesseract", data / "failed.png", "stdout"], env=dict(os.environ, OMP_THREAD_LIMIT="1"))
        raise
    finally:
        external.terminate()
        external.wait(timeout=10)
        if app.poll() is None:
            os.killpg(app.pid, signal.SIGTERM)
            app.wait(timeout=10)
