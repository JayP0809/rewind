# Converts Natural Earth 1:50m Admin 0 countries (public domain) into the projected,
# simplified SVG path module used by Prototype D. Usage:
#   python3 -I scripts/build-geo-data.py <ne_50m_admin_0_countries.geojson> src/views/geographic-network/geo-data.ts
# Source: https://github.com/nvkelso/natural-earth-vector (geojson/ne_50m_admin_0_countries.geojson)
import json, math, sys
src, out = sys.argv[1], sys.argv[2]
LON0, LON1, LAT0, LAT1 = -170.0, 60.0, 5.0, 84.0   # kept extent (view is smaller)
K, COS = 10.0, math.cos(math.radians(42))
def proj(lon, lat): return ((lon + 130) * COS * K, (70 - lat) * K)
def dp(pts, tol):
    if len(pts) < 3: return pts
    a, b = pts[0], pts[-1]; dmax, idx = 0, 0
    for i in range(1, len(pts)-1):
        p = pts[i]; dx, dy = b[0]-a[0], b[1]-a[1]
        if dx == dy == 0: d = math.hypot(p[0]-a[0], p[1]-a[1])
        else: d = abs(dy*p[0]-dx*p[1]+b[0]*a[1]-b[1]*a[0]) / math.hypot(dx, dy)
        if d > dmax: dmax, idx = d, i
    if dmax > tol: return dp(pts[:idx+1], tol)[:-1] + dp(pts[idx:], tol)
    return [a, b]
data = json.load(open(src))
res = []
for f in data["features"]:
    pr = f["properties"]; g = f["geometry"]
    polys = g["coordinates"] if g["type"] == "MultiPolygon" else [g["coordinates"]]
    parts = []
    for poly in polys:
        for ring in poly[:1]:  # outer rings only; lakes omitted at this scale
            if not any(LON0 <= x <= LON1 and LAT0 <= y <= LAT1 for x, y in ring): continue
            pts = [proj(x, y) for x, y in ring]
            pts = dp(pts, 1.2)
            if len(pts) < 4: continue
            parts.append("M" + "L".join(f"{x:.0f},{y:.0f}" for x, y in pts) + "Z")
    if parts:
        res.append({"iso": pr.get("ADM0_A3"), "name": pr.get("NAME"), "d": "".join(parts)})
with open(out, "w") as o:
    o.write("// Generated from Natural Earth 1:50m Admin 0 countries (public domain, naturalearthdata.com).\n")
    o.write("// Equidistant cylindrical, standard parallel 42N: x = (lon + 130) * cos(42) * 10, y = (70 - lat) * 10.\n")
    o.write("// Outer rings only, Douglas-Peucker simplified (1.2 units). Regenerate with scripts/build-geo-data.py.\n\n")
    o.write("export interface CountryShape { iso: string; name: string; d: string }\n\n")
    o.write("export const COUNTRIES: readonly CountryShape[] = " + json.dumps(res, separators=(",", ":")) + ";\n")
print(len(res), "countries")
