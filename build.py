#!/usr/bin/env python3
"""1) Assembles src/food.html (published as the claude.ai artifact) from the parts in src/ and tools/data.json.
   2) Builds the offline PWA in docs/ from src/food.html for GitHub Pages — same scheme as the training diary."""
import hashlib, pathlib, shutil, subprocess, sys
ROOT = pathlib.Path(__file__).parent
S = ROOT / "src"
subprocess.run([sys.executable, str(ROOT / "tools/gen_data.py")], check=True)
rd = lambda p: (S / p).read_text(encoding="utf8")
js = rd("app.js").replace("/*@@HELPERS@@*/", rd("helpers.js")).replace("/*@@ATOMS@@*/", rd("atoms.js"))
page = (rd("template.html").replace("/*@@CSS@@*/", rd("base.css") + rd("extra.css"))
        .replace("/*@@DATA@@*/", (ROOT / "tools/data.json").read_text(encoding="utf8")).replace("/*@@JS@@*/", js))
(S / "food.html").write_text(page, encoding="utf8")
# claude.ai artifact: a full document (cloud db sync; no service worker there)
(ROOT / "artifact.html").write_text('<!DOCTYPE html>\n<html lang="ru">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">\n<style>:root{padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px)}body{margin:0}[hidden]{display:none!important}</style>\n</head>\n<body>\n' + page + "\n</body>\n</html>\n", encoding="utf8")
head = """<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="#19211F">
<link rel="manifest" href="manifest.webmanifest">
<link rel="icon" href="icon-192.png">
<link rel="apple-touch-icon" href="icon-192.png">
<style>:root{padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px)}body{margin:0;font:14px system-ui,sans-serif}img{max-width:100%}[hidden]{display:none!important}</style>
</head>
<body>
"""
html = head + page + "\n</body>\n</html>\n"
out = ROOT / "docs"; out.mkdir(exist_ok=True)
(out / "index.html").write_text(html, encoding="utf8")
for f in ["manifest.webmanifest", "icon-192.png", "icon-512.png"]:
    shutil.copy(ROOT / "pwa" / f, out / f)
version = hashlib.sha256(html.encode()).hexdigest()[:10]
(out / "sw.js").write_text((ROOT / "pwa/sw.js").read_text(encoding="utf8").replace("__VERSION__", version), encoding="utf8")
(out / ".nojekyll").write_text("")
print("built src/food.html and docs/ version", version)
