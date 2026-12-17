"""Write synthetic scans in the app's export format (for on-device parity tests).
   python3 -I tools/export_synth.py   ->  data/synth/<id>/ (+ expected.json with Python results)"""
import json
import sys

sys.path.insert(0, __file__.rsplit("/", 1)[0])
from pipeline import analyze  # noqa: E402
from scanio import DATA  # noqa: E402
from synth import make_scan  # noqa: E402

out = DATA / "synth"
out.mkdir(parents=True, exist_ok=True)
expected = {}
for seed in range(4):
    for has_lens in (True, False):
        sid = f"synth_s{seed}_{'lens' if has_lens else 'nolens'}"
        d = out / sid
        d.mkdir(exist_ok=True)
        views, lenses = make_scan(seed=seed, lens=has_lens)
        h, w = views[0].lit.shape
        meta = {"id": sid, "width": w, "height": h, "views": []}
        for k, v in enumerate(views):
            v.lit.tofile(d / f"v{k}_lit.y")
            v.unlit.tofile(d / f"v{k}_unlit.y")
            if v.lit2 is not None:
                v.lit2.tofile(d / f"v{k}_lit2.y")
            meta["views"].append({"index": k})
        (d / "meta.json").write_text(json.dumps(meta))
        res = analyze(views)
        expected[sid] = {
            "lenses": lenses,
            "aligned": len(res.aligned_views),
            "spots": [{"x": t.x0 / res.scale, "y": t.y0 / res.scale, "score": t.score, "band": t.band,
                       "dropped": t.dropped} for t in res.tracks[:8]],
        }
# real labelled scans too, so the phone is checked against Python on real camera frames
import shutil  # noqa: E402

from scanio import SCANS, load_labels, load_scan  # noqa: E402

for sid, lab in sorted(load_labels().items()):
    d = out / f"real_{sid[5:]}"
    shutil.copytree(SCANS / sid, d, dirs_exist_ok=True)
    res = analyze(load_scan(d).views)
    expected[d.name] = {
        "lenses": lab["lenses"],
        "aligned": len(res.aligned_views),
        "spots": [{"x": t.x0 / res.scale, "y": t.y0 / res.scale, "score": t.score, "band": t.band,
                   "dropped": t.dropped} for t in res.tracks[:8]],
    }
(out / "expected.json").write_text(json.dumps(expected, indent=1))
print("wrote", len(expected), "synthetic scans to", out)
