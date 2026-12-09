// Builds dev/preview.html: Index.html + in-memory GAS mock + Code.gs, so the
// whole app runs in a normal browser without Google. Usage: node dev/build-preview.js
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..');
const mock = fs.readFileSync(path.join(__dirname, 'gas-mock.js'), 'utf8');
const code = fs.readFileSync(path.join(root, 'Code.gs'), 'utf8');
const shim = `
window.__mockFileUrl = function (id) { var f = DriveApp._files[id]; return f ? f.dataUrl() : ''; };
function __runner(h) {
  return new Proxy({}, { get: function (_, k) {
    if (k === 'withSuccessHandler') return function (f) { return __runner(Object.assign({}, h, { s: f })); };
    if (k === 'withFailureHandler') return function (f) { return __runner(Object.assign({}, h, { f: f })); };
    return function () {
      var args = JSON.parse(JSON.stringify(Array.prototype.slice.call(arguments)));
      setTimeout(function () {
        try { var r = window[k].apply(null, args); h.s && h.s(r === undefined ? null : JSON.parse(JSON.stringify(r))); }
        catch (e) { console.warn('server error', e.message); h.f && h.f({ message: e.message }); }
      }, 120);
    };
  } });
}
window.google = { script: { run: __runner({}) } };
doGet();`;
let html = fs.readFileSync(path.join(root, 'Index.html'), 'utf8');
html = html.replace('<script>', '<script>\n' + mock + '\n</script>\n<script>\n' + code + '\n' + shim + '\n</script>\n<script>');
fs.writeFileSync(path.join(__dirname, 'preview.html'), html);
console.log('wrote dev/preview.html');
