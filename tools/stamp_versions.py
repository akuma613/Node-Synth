"""Cache-busting for GitHub Pages: rewrites index.html so every JS/CSS URL carries a content hash.

GitHub Pages lets browsers cache files for ~10 minutes. Without this, a browser can mix cached old
modules with freshly fetched new ones after a deploy (e.g. the new transport bar driving an old
animation loop). Run before committing whenever js/ or style.css changed:

    python3 tools/stamp_versions.py
"""
import hashlib, json, pathlib, re, sys

root = pathlib.Path(__file__).resolve().parent.parent
index = root / 'index.html'

def short_hash(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()[:10]

js_files = sorted((root / 'js').rglob('*.js'))  # includes js/nodes/ and js/dsp/ (the AudioWorklet)
rel = lambda p: p.relative_to(root).as_posix()
imports = {f'./{rel(p)}': f'./{rel(p)}?v={short_hash(p)}' for p in js_files}
css_files = [root / 'style.css', root / 'studio.css']
build = hashlib.sha256(''.join(sorted(imports.values())).encode() + b''.join(p.read_bytes() for p in css_files if p.exists())).hexdigest()[:8]

html = index.read_text()
importmap = json.dumps({'imports': imports}, indent=4).replace('\n', '\n    ')
html, n1 = re.subn(r'<script type="importmap">.*?</script>',
                   f'<script type="importmap">\n    {importmap}\n    </script>', html, flags=re.S)
html, n2 = re.subn(r'href="style\.css(\?v=[^"]*)?"', f'href="style.css?v={short_hash(root / "style.css")}"', html)
for css in css_files[1:]:
    if css.exists():
        html = re.sub(rf'href="{css.name}(\?v=[^"]*)?"', f'href="{css.name}?v={short_hash(css)}"', html)
html, n3 = re.subn(r'data-build="[^"]*"', f'data-build="{build}"', html)
if not (n1 and n2 and n3):
    sys.exit(f'index.html is missing a marker (importmap={n1}, style.css={n2}, data-build={n3})')
index.write_text(html)
print(f'stamped {len(imports)} modules + {len([c for c in css_files if c.exists()])} stylesheets, build {build}')
