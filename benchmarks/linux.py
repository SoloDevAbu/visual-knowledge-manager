"""Offline production smoke for the Codex Debian image. Run inside Xvfb."""
import hashlib
import json
import os
from pathlib import Path
import signal
import sqlite3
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


def check_note(conn, task=False):
    version, body, plain = conn.execute("SELECT format_version,document,plain_text FROM note_documents").fetchone()
    first = json.loads(body)["content"][0]["content"][0]
    expected = "Persistent body"
    if task:
        expected += "\n[x] Completed"
        item = json.loads(body)["content"][1]["content"][0]
        if item["type"] != "list_item" or item["attrs"]["checked"] is not True:
            raise RuntimeError("Missing completed task")
    if version != 3 or plain != expected or first.get("marks") != [{"type": "strong"}]:
        raise RuntimeError("Rich note formatting or derived text lost")


def snapshot(root):
    processes = [root, *root.children(recursive=True)]
    ticks = rss = 0
    for proc in processes:
        usage = proc.cpu_times()
        ticks += usage.user + usage.system
        rss += proc.memory_info().rss
    return ticks, rss


def idle(pid, label):
    root = psutil.Process(pid)
    before, _ = snapshot(root)
    start = time.monotonic()
    time.sleep(15)
    after, rss = snapshot(root)
    print(label, "CPU (% of one core)", 100 * (after - before) / (time.monotonic() - start))
    print(label, "RSS (MiB)", rss / 2**20)
    parts = [(p.name(), p.memory_full_info().pss) for p in [root, *root.children(recursive=True)]]
    print(label, "PSS (MiB)", sum(n for _, n in parts) / 2**20)
    print(label, "process PSS (MiB)", [(name, round(n / 2**20, 1)) for name, n in parts])


def screen(path, expected, *, graph=False):
    subprocess.run(["import", "-window", "root", path], check=True)
    source = path
    if dark_header(path):
        # Remove the low-contrast grid for OCR while keeping the original for
        # the independent theme assertion.
        source = path.with_suffix(".ocr.png")
        subprocess.run(["convert", path, "-colorspace", "Gray", "-threshold",
                        "52%", "-negate", source], check=True)
    text = subprocess.check_output(["tesseract", source, "stdout"], text=True)
    if graph:
        # Full-screen OCR may join the number to the noun.
        compact = "".join(text.split())
        if "2items" not in compact or "0links" not in compact or "example.org" not in text:
            raise RuntimeError(text)
    if expected not in text:
        raise RuntimeError(text)


def stop(app):
    if app.poll() is None:
        os.killpg(app.pid, signal.SIGTERM)
    app.wait(timeout=10)


def dark_header(path):
    level = subprocess.check_output(
        ["convert", path, "-format", "%[fx:p{600,30}.g]", "info:"], text=True)
    return float(level) < 0.5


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
        if binary.stat().st_size > 12640592 + 2 * 1024 * 1024:
            raise RuntimeError("Linux binary exceeds Phase 7 plus 2 MiB preview budget")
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
        for proc in [root, *root.children(recursive=True)]:
            print(proc.name(), "PSS MiB", round(proc.memory_full_info().pss / 2**20, 1))
        subprocess.run(["xdotool", "mousemove", "80", "690", "click", "1"], check=True)
        time.sleep(1)
        screen(data / "settings.png", "Appearance")
        # Locate the native webview control without relying on theme-specific
        # vertical spacing. Status and diagnostics come from main-only IPC.
        labels = subprocess.check_output(
            ["tesseract", data / "settings.png", "stdout", "tsv"], text=True)
        for line in labels.splitlines():
            fields = line.split("\t")
            if len(fields) == 12 and fields[-1].lower().startswith("backups"):
                x, y, width, height = map(int, fields[6:10])
                subprocess.run(["xdotool", "mousemove", str(x + width // 2),
                                str(y + height // 2), "click", "1"], check=True)
                break
        else:
            raise RuntimeError("No recovery settings control")
        time.sleep(1)
        screen(data / "recovery.png", "No folder selected")
        subprocess.run(["xdotool", "key", "Escape"], check=True)
        time.sleep(.4)
        if dark_header(data / "shell.png"):
            raise RuntimeError("Unexpected fresh theme")
        subprocess.run(["xdotool", "mousemove", "1060", "28", "click", "1"], check=True)
        time.sleep(1)
        conn = sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)
        try:
            saved = conn.execute("SELECT value,revision FROM preferences WHERE key='theme'").fetchone()
            if saved != ("dark", 1):
                raise RuntimeError("No committed theme")
            if conn.execute("PRAGMA user_version").fetchone() != (14,):
                raise RuntimeError("Unexpected schema")
            subprocess.run(["xdotool", "mousemove", "80", "145", "click", "1"], check=True)
            time.sleep(.6)
            subprocess.run(["xdotool", "search", "--onlyvisible", "--name", "Visual Knowledge Manager", "windowfocus"], check=True)
            subprocess.run(["xdotool", "mousemove", "646", "357", "click", "1"], check=True)
            for title in ["Studio", "Blueprint"]:
                subprocess.run(["xdotool", "type", title], check=True)
                subprocess.run(["xdotool", "key", "Return"], check=True)
                time.sleep(1)
                if title == "Studio":
                    subprocess.run(["xdotool", "mousemove", "1000", "108", "click", "1"], check=True)
                    time.sleep(.6)
            row = conn.execute("SELECT w.title,b.title FROM preferences p JOIN workspaces w "
                               "ON p.workspace=w.id JOIN boards b ON b.id=p.board "
                               "WHERE p.key='theme' AND b.workspace=w.id").fetchone()
            if row != ("Studio", "Blueprint"):
                raise RuntimeError("No committed selection")
            subprocess.run(["xdotool", "mousemove", "655", "400", "click", "1",
                            "key", "Right", "key", "equal", "key", "g"], check=True)
            time.sleep(1)
            camera = conn.execute("SELECT x,zoom,grid,revision FROM board_views "
                                  "WHERE board=(SELECT board FROM preferences WHERE key='theme')").fetchone()
            if camera != (60, 1.25, 0, 1):
                raise RuntimeError(f"Expected a coalesced camera save, got {camera}")
            idle(app.pid, "Empty board")
            subprocess.run(["xdotool", "mousemove", "470", "340", "click", "--repeat", "2", "--delay", "80", "1"], check=True)
            time.sleep(.6)
            subprocess.run(["xdotool", "type", "Offline note"], check=True)
            subprocess.run(["xdotool", "key", "Tab", "ctrl+b"], check=True)
            subprocess.run(["xdotool", "type", "Persistent body"], check=True)
            subprocess.run(["xdotool", "key", "ctrl+Return"], check=True)
            time.sleep(1)
            created = conn.execute("SELECT i.title,i.content,p.style FROM placements p JOIN items i ON p.item=i.id").fetchall()
            if created != [("Offline note","Persistent body",2)]:
                raise RuntimeError("Card was not committed before restart")
            check_note(conn)
            original = conn.execute("SELECT x FROM placements").fetchone()[0]
            subprocess.run(["xdotool", "mousemove", "470", "340", "click", "1", "key", "Right"], check=True)
            time.sleep(.7)
            if conn.execute("SELECT x,revision FROM placements").fetchone() != (original+1, 2):
                raise RuntimeError("No committed nudge")
            subprocess.run(["xdotool", "key", "ctrl+z"], check=True)
            time.sleep(.7)
            if conn.execute("SELECT x,revision FROM placements").fetchone() != (original, 3):
                raise RuntimeError("No committed undo")
            subprocess.run(["xdotool", "key", "Return"], check=True)
            time.sleep(.6)
            subprocess.run(["xdotool", "key", "ctrl+End", "Return"], check=True)
            subprocess.run(["xdotool", "type", "--delay", "24", "[x] Completed"], check=True)
            time.sleep(1.3)
            check_note(conn, task=True)
        finally:
            conn.close()
    finally:
        stop(app)

    # The disposable profile is closed. Simulate an overdue schedule and
    # exercise the real native startup consumer while restoring a board.
    (db.parent / "backup-policy.json").write_text(json.dumps({
        "folder": folder, "hours": 24, "keep": 2, "include": False, "last": 0,
    }))
    # Reuse the profile after interrupting the application, including any WAL.
    restart = time.monotonic()
    app = subprocess.Popen([*args, binary], start_new_session=True)
    try:
        # A dying window from the previous process can disappear during XQueryTree.
        while True:
            probe = subprocess.run(["xdotool", "search", "--onlyvisible", "--name",
                                    "Visual Knowledge Manager"], capture_output=True)
            # A title match alone can report the dying previous window as
            # the new launch (observed as low as 4 ms). Xvfb is isolated.
            if probe.returncode == 0 and probe.stdout.strip():
                owners = {str(child.pid) for child in psutil.Process(app.pid).children(recursive=True)}
                if any(subprocess.run(["xdotool", "getwindowpid", wid],
                                      capture_output=True, text=True).stdout.strip() in owners
                       for wid in probe.stdout.decode().split()):
                    break
            if app.poll() is not None or time.monotonic() - restart > 30:
                raise RuntimeError("Restored window did not appear")
            time.sleep(.025)
        print("Restart to visible window (ms)", round(1000 * (time.monotonic() - restart)))
        time.sleep(4)
        screen(data / "restart.png", "Blueprint")
        vault = data / "VKM Backups"
        manifest, = (vault / "snapshots").iterdir()
        raw = manifest.read_bytes()
        record = json.loads(raw)
        if hashlib.sha256(raw).hexdigest() != manifest.name or not record["automatic"]:
            raise RuntimeError("Invalid scheduled backup")
        offline = data / "scheduled.sqlite3"
        with offline.open("xb") as out:
            for digest in record["chunks"]:
                part = (vault / "objects" / digest).read_bytes()
                if hashlib.sha256(part).hexdigest() != digest:
                    raise RuntimeError("Invalid scheduled database chunk")
                out.write(part)
        saved_db = sqlite3.connect(offline.as_uri() + "?immutable=1", uri=True)
        try:
            check_note(saved_db, task=True)
            if saved_db.execute("PRAGMA quick_check").fetchone() != ("ok",):
                raise RuntimeError("Scheduled database failed verification")
        finally:
            saved_db.close()
        print("Verified scheduled snapshot after interrupted session", record["size"])
        screen(data / "note.png", "Offline note")
        if not dark_header(data / "restart.png"):
            raise RuntimeError("Theme did not survive restart")
        subprocess.run(["xdotool", "search", "--onlyvisible", "--name",
                        "Visual Knowledge Manager", "windowfocus", "mousemove",
                        "655", "400", "click", "1", "key", "Right"], check=True)
        time.sleep(1)
        conn = sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)
        try:
            check_note(conn, task=True)
            if conn.execute("SELECT x,zoom,grid,revision FROM board_views").fetchone() != (108, 1.25, 0, 2):
                raise RuntimeError("Camera did not survive restart")
        finally:
            conn.close()
        idle(app.pid, "Idle board")
        print("Offline theme, selection, card, task autosave, undo and camera persistence passed")
        # Click the bookmark tool only after sampling the original idle board.
        subprocess.run(["xdotool", "mousemove", "644", "162", "click", "1"], check=True)
        time.sleep(.8)
        url = "https://example.org/guide?edition=2#section"
        subprocess.run(["xdotool", "type", url], check=True)
        subprocess.run(["xdotool", "key", "Return"], check=True)
        time.sleep(1)
        with sqlite3.connect(db.as_uri() + "?mode=ro", uri=True) as conn:
            bookmark = conn.execute("SELECT b.original,b.status,b.attempted,p.style "
                                    "FROM bookmarks b JOIN placements p ON b.item=p.item").fetchall()
            if bookmark != [(url, "offline", None, 1)]:
                raise RuntimeError("No offline bookmark placement")
        print("Offline native bookmark creation passed")
        # Exercise the production search reader, destination and writer offline.
        subprocess.run(["xdotool", "key", "ctrl+k"], check=True)
        time.sleep(.8)
        subprocess.run(["xdotool", "type", "Persistent"], check=True)
        time.sleep(.8)
        screen(data / "search.png", "Offline note")
        subprocess.run(["xdotool", "key", "Return"], check=True)
        time.sleep(1)
        with sqlite3.connect(db.as_uri() + "?mode=ro", uri=True) as conn:
            if conn.execute("SELECT term FROM search_history").fetchall() != [("Persistent",)]:
                raise RuntimeError("No acknowledged search navigation")
        print("Offline note search and placement navigation passed")
        # The idle-board sample predates loading bookmark and search modules.
        cycles = int(os.environ.get("VKM_GRAPH_CYCLES", "0"))
        if cycles:
            idle(app.pid, "Before graph")
        # Search occupies one new sidebar row above Knowledge graph.
        subprocess.run(["xdotool", "mousemove", "96", "400", "click", "1"], check=True)
        time.sleep(1)
        screen(data / "graph.png", "Knowledge graph", graph=True)
        idle(app.pid, "Open graph")
        subprocess.run(["xdotool", "key", "Escape"], check=True)
        time.sleep(.6)
        screen(data / "board.png", "Blueprint")
        idle(app.pid, "Closed graph")
        # Optional repeated lifecycle probe. Keep the original single-close sample.
        for i in range(cycles):
            subprocess.run(["xdotool", "mousemove", "96", "400", "click", "1"], check=True)
            time.sleep(.8)
            screen(data / "graph.png", "Knowledge graph", graph=True)
            subprocess.run(["xdotool", "key", "Escape"], check=True)
            time.sleep(.5)
            screen(data / "board.png", "Blueprint")
            if i + 1 in {cycles // 2, cycles}:
                idle(app.pid, f"After {i + 1} additional graph cycles")
        # Synthetic mouse samples exercise WebKitGTK, IPC and SQLite together.
        subprocess.run(["xdotool", "mousemove", "940", "530", "click", "1",
                        "key", "p", "sleep", ".3", "mousedown", "1",
                        "sleep", ".1", "mousemove", "865", "590", "sleep", ".1",
                        "mousemove", "835", "562", "sleep", ".1", "mouseup", "1"], check=True)
        with sqlite3.connect(db.as_uri() + "?mode=ro", uri=True) as conn:
            for keys, count in [([], 1), (["v", "ctrl+z"], 0), (["ctrl+shift+z"], 1)]:
                if keys:
                    subprocess.run(["xdotool", "key", *keys], check=True)
                for _ in range(30):
                    time.sleep(.1)
                    strokes = conn.execute("SELECT count(*) FROM placements WHERE "
                                           "json_extract(art,'$.vector.kind')='pen' AND "
                                           "json_array_length(art,'$.vector.points')>=6").fetchone()
                    if strokes == (count,):
                        break
                else:
                    raise RuntimeError(f"Expected {count} pen strokes after {keys}, saw {strokes}")
        print("Offline drawing, undo and redo passed")
    finally:
        stop(app)
