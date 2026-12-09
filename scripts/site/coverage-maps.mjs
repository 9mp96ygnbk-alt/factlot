// High-level Texas overview maps drawn from site/_content/coverage-geometry.json (state FIPS "48").
// Deliberately clean and architectural: state silhouette, major Texas commercial corridors, and
// high-level regional/metro markers — no county-by-county choropleth or heat map.

const esc = (s) =>
  String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

/** The bounding box of a path made of M, l and Z commands (the geometry file's only commands). */
export function box(d) {
  const xs = [];
  const ys = [];
  let x = 0;
  let y = 0;
  for (const [, cmd, body] of d.matchAll(/([MlZ])([^MlZ]*)/g)) {
    const nums = (body.match(/-?\d*\.?\d+/g) ?? []).map(Number);
    if (cmd === "M") {
      [x, y] = nums;
      xs.push(x);
      ys.push(y);
    }
    if (cmd === "l")
      for (let i = 0; i + 1 < nums.length; i += 2) {
        x += nums[i];
        y += nums[i + 1];
        xs.push(x);
        ys.push(y);
      }
  }
  return {
    x0: Math.min(...xs),
    x1: Math.max(...xs),
    y0: Math.min(...ys),
    y1: Math.max(...ys),
  };
}

export const TEXAS_VIEW = [252, 336, 356, 276];

/** High-level Texas commercial real estate metro and regional overview markers. */
export const TEXAS_HUBS = [
  {
    id: "houston",
    name: "Greater Houston",
    sub: "Gulf Coast",
    x: 509.1,
    y: 507.5,
    lx: 526,
    ly: 510,
    anchor: "start",
    major: true,
  },
  {
    id: "dfw",
    name: "Dallas-Fort Worth",
    x: 480.0,
    y: 440.7,
    lx: 480,
    ly: 428.5,
    anchor: "middle",
    major: true,
  },
  {
    id: "austin",
    name: "Austin",
    x: 463.4,
    y: 496.1,
    lx: 453,
    ly: 493.5,
    anchor: "end",
    major: true,
  },
  {
    id: "san-antonio",
    name: "San Antonio",
    x: 449.3,
    y: 515.9,
    lx: 442,
    ly: 525,
    anchor: "end",
    major: true,
  },
  {
    id: "permian",
    name: "Permian Basin",
    x: 382.4,
    y: 457.6,
    lx: 382.4,
    ly: 470,
    anchor: "middle",
    major: false,
  },
  {
    id: "panhandle",
    name: "Panhandle",
    x: 389.5,
    y: 397.5,
    lx: 398,
    ly: 400,
    anchor: "start",
    major: false,
  },
  {
    id: "el-paso",
    name: "El Paso",
    x: 301.5,
    y: 454.6,
    lx: 291,
    ly: 457,
    anchor: "end",
    major: false,
  },
  {
    id: "coastal-bend",
    name: "Coastal Bend",
    x: 467.9,
    y: 553.9,
    lx: 477.5,
    ly: 556.5,
    anchor: "start",
    major: false,
  },
  {
    id: "rgv",
    name: "Rio Grande Valley",
    x: 467.0,
    y: 591.2,
    lx: 476.5,
    ly: 593.5,
    anchor: "start",
    major: false,
  },
];

const SLUG_TO_REGION = {
  harris: "houston",
  galveston: "houston",
  jefferson: "houston",
  brazos: "houston",
  dallas: "dfw",
  collin: "dfw",
  denton: "dfw",
  grayson: "dfw",
  johnson: "dfw",
  kaufman: "dfw",
  travis: "austin",
  williamson: "austin",
  bell: "austin",
  guadalupe: "san-antonio",
  midland: "permian",
  ector: "permian",
  nueces: "coastal-bend",
  cameron: "rgv",
};

/** Maps a county or region slug to its high-level Texas overview region id, if any. */
export function regionForSlug(slug) {
  if (!slug) return null;
  if (TEXAS_HUBS.some((h) => h.id === slug)) return slug;
  return SLUG_TO_REGION[slug] ?? null;
}

const CORRIDORS_D = [
  "M480 440.7Q496 474 509.1 507.5",
  "M480 440.7Q473 469 463.4 496.1L449.3 515.9",
  "M301.5 454.6Q375 486 449.3 515.9Q479 512 509.1 507.5",
  "M382.4 457.6Q431 448 480 440.7",
  "M509.1 507.5Q488 531 467.9 553.9L467 591.2",
  "M389.5 397.5L382.4 457.6",
].join("");

const GRID_D =
  "M308 336V612M364 336V612M420 336V612M476 336V612M532 336V612M588 336V612M252 372H608M252 428H608M252 484H608M252 540H608M252 596H608";

const STANDALONE_STYLE = `<style>
.txov-bg{fill:#fcfbf7}
.txov-grid{fill:none;stroke:#e6e0d2;stroke-width:.6}
.txov-shadow{fill:#dfd9cb;opacity:.65}
.txov-land{fill:#f4f1ea;stroke:#12171c;stroke-width:1.45;stroke-linejoin:round}
.txov-tri{fill:#b83707;opacity:.055}
.txov-corridor{fill:none;stroke:#857e6e;stroke-width:1.05;stroke-dasharray:3 3;stroke-linecap:round}
.txov-ring{fill:#fcfbf7;fill-opacity:.75;stroke:#857e6e;stroke-width:1}
.is-major .txov-ring{stroke:#b83707;stroke-width:1.2}
.txov-halo{fill:none;stroke:#b83707;stroke-width:.9;stroke-dasharray:2.2 2;opacity:.7}
.txov-dot{fill:#3a424a;stroke:#fcfbf7;stroke-width:.9}
.is-major .txov-dot{fill:#b83707}
.txov-lbl{fill:#12171c;font-family:ui-sans-serif,system-ui,-apple-system,sans-serif;font-size:6.8px;font-weight:600;paint-order:stroke;stroke:#fcfbf7;stroke-width:2.6px;stroke-linejoin:round}
.is-major .txov-lbl{font-size:7.5px;font-weight:700}
.txov-sub{paint-order:stroke;stroke:#fcfbf7;stroke-width:2.4px;stroke-linejoin:round}
.txov-sub,.txov-meta,.txov-coord{fill:#5b636b;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:5.3px}
.txov-coord{font-size:4.6px;opacity:.75}
.txov-kicker{fill:#12171c;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:6px;font-weight:600;letter-spacing:.08em}
.txov-rule{fill:none;stroke:#b4ad9c;stroke-width:.75}
@media (prefers-color-scheme:dark){
.txov-bg{fill:#161c21}
.txov-grid{stroke:#222b33}
.txov-shadow{fill:#080b0d;opacity:.7}
.txov-land{fill:#1c242b;stroke:#c6cacd}
.txov-tri{fill:#ff7d45;opacity:.08}
.txov-corridor{stroke:#6b7783}
.txov-ring{fill:#161c21;stroke:#6b7783}
.is-major .txov-ring{stroke:#ff7d45}
.txov-halo{stroke:#ff7d45}
.txov-dot{fill:#c6cacd;stroke:#161c21}
.is-major .txov-dot{fill:#ff7d45}
.txov-lbl{fill:#ece8df;stroke:#161c21}
.txov-sub{stroke:#161c21}
.txov-sub,.txov-meta,.txov-coord{fill:#9ba4ac}
.txov-kicker{fill:#ece8df}
.txov-rule{stroke:#3d4852}
}
</style>
`;

/**
 * Clean, high-level Texas overview SVG: state silhouette, subtle survey grid, primary commercial
 * corridors, and major metro/regional markers (no county choropleth or heat map).
 */
export function texasOverviewSvg(
  geo,
  { idPrefix = "txov", focusHub = null, standalone = false } = {},
) {
  const txState = geo?.states?.["48"];
  if (!txState?.d)
    throw new Error("coverage-maps: Texas state boundary (48) missing");
  const [vx, vy, vw, vh] = TEXAS_VIEW;
  const activeId = regionForSlug(focusHub);
  const titleText = activeId
    ? `Texas commercial real estate overview — ${TEXAS_HUBS.find((h) => h.id === activeId)?.name ?? "Texas"} highlighted`
    : "Texas commercial real estate overview: major metro markets and commercial corridors";

  const nodes = TEXAS_HUBS.map((h) => {
    const focused = activeId === h.id;
    const cls = [
      "txov-hub",
      h.major || focused ? "is-major" : "is-regional",
      focused ? "is-focus" : "",
    ]
      .filter(Boolean)
      .join(" ");
    const ringR = focused ? 7.6 : h.major ? 6.2 : 4.5;
    const dotR = focused ? 3.1 : h.major ? 2.6 : 1.9;
    const halo = focused
      ? `<circle class="txov-halo" cx="${h.x}" cy="${h.y}" r="11.2"/>`
      : "";
    const sub = h.sub
      ? `<text class="txov-sub" x="${h.lx}" y="${h.ly + 7.6}" text-anchor="${h.anchor}">${esc(h.sub)}</text>`
      : "";
    return `<g class="${cls}" data-hub="${esc(h.id)}">${halo}<circle class="txov-ring" cx="${h.x}" cy="${h.y}" r="${ringR}"/><circle class="txov-dot" cx="${h.x}" cy="${h.y}" r="${dotR}"/><text class="txov-lbl" x="${h.lx}" y="${h.ly}" text-anchor="${h.anchor}">${esc(h.name)}</text>${sub}</g>`;
  }).join("\n");

  const attrs = standalone
    ? `xmlns="http://www.w3.org/2000/svg" viewBox="${vx} ${vy} ${vw} ${vh}" width="712" height="552"`
    : `class="covsvg txov" viewBox="${vx} ${vy} ${vw} ${vh}" role="img" aria-labelledby="${esc(idPrefix)}-t" xmlns="http://www.w3.org/2000/svg"`;
  const titleEl = standalone
    ? `<title>${esc(titleText)}</title>`
    : `<title id="${esc(idPrefix)}-t">${esc(titleText)}</title>`;

  return `<svg ${attrs}>
${titleEl}
${standalone ? STANDALONE_STYLE : ""}<rect class="txov-bg" x="${vx}" y="${vy}" width="${vw}" height="${vh}" rx="6"/>
<path class="txov-grid" d="${GRID_D}"/>
<text class="txov-coord" x="308" y="344" text-anchor="middle">104°W</text>
<text class="txov-coord" x="420" y="344" text-anchor="middle">100°W</text>
<text class="txov-coord" x="532" y="344" text-anchor="middle">96°W</text>
<text class="txov-coord" x="603" y="426" text-anchor="end">33°N</text>
<text class="txov-coord" x="603" y="538" text-anchor="end">29°N</text>
<path class="txov-shadow" d="${txState.d}" transform="translate(2.2 2.8)"/>
<path class="txov-land" d="${txState.d}"/>
<path class="txov-tri" d="M480 440.7L509.1 507.5L449.3 515.9L463.4 496.1Z"/>
<path class="txov-corridor" d="${CORRIDORS_D}"/>
<g class="txov-stamp" aria-hidden="true">
<text class="txov-kicker" x="265" y="355">STATE OF TEXAS</text>
<path class="txov-rule" d="M265 360.5H342"/>
<text class="txov-meta" x="265" y="369">CRE MARKET OVERVIEW</text>
<circle class="txov-ring" cx="269" cy="581" r="3.4"/>
<circle class="txov-dot" cx="269" cy="581" r="1.5"/>
<text class="txov-meta" x="277" y="583">Major CRE Metro</text>
<path class="txov-corridor" d="M264.5 593H273.5"/>
<text class="txov-meta" x="277" y="595">Commercial Corridor</text>
</g>
${nodes}
</svg>${standalone ? "\n" : ""}`;
}

/**
 * Standalone high-level Texas overview SVG written to /coverage/map-mini.svg (carries its own
 * light and dark palette and loads no external resources).
 */
export function miniMapSvg(geo) {
  return texasOverviewSvg(geo, { standalone: true });
}
