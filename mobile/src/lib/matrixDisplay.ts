// Render glyphs with the device's CJK fonts, then mask them with an LED grid.
// Recognition never runs in this view. Transcripts enter only through textContent.
export const MATRIX_HTML = `<!doctype html>
<html><head>
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<style>
* { box-sizing:border-box; -webkit-user-select:none }
:root { --ink:#38bdf8; --dots:radial-gradient(circle, #000 0.85px, transparent 1.19px) 0 0 / 2.5px 2.5px repeat }
body { background:#060b0f; margin:0; overscroll-behavior:none }
body::before { position:fixed; inset:0; content:""; background:var(--ink); opacity:.1; -webkit-mask:var(--dots); mask:var(--dots) }
main { position:relative; padding:20px 15px 30px; font:700 clamp(32px,9.6vw,50px)/1.48 monospace;
  letter-spacing:.025em; white-space:pre-wrap; overflow-wrap:anywhere; color:var(--ink);
  -webkit-mask:var(--dots); mask:var(--dots) }
#preview { opacity:.73 }
#caret { display:inline-block; width:.53em; height:.95em; margin-left:5px; vertical-align:-.08em;
  background:var(--ink); animation:blink 1.1s steps(1) infinite }
@keyframes blink { 65% { opacity:.18 } }
@media (prefers-reduced-motion:reduce) { #caret { animation:none } }
</style></head>
<body><main><span id="stable"></span><span id="preview"></span><span id="caret"></span></main>
<script>
window.display = function (ink, stable, preview, listening) {
  document.documentElement.style.setProperty('--ink', ink);
  document.getElementById('stable').textContent = stable;
  document.getElementById('preview').textContent = preview;
  document.getElementById('caret').style.display = listening ? 'inline-block' : 'none';
  window.scrollTo(0, document.body.scrollHeight);
};
</script></body></html>`;
