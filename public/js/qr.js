// QR-Code-Matrix, komplett offline (vendor/qrcode.js, MIT) – kein externer Dienst sieht den Link.
// Das SVG baut host.js per DOM (createElementNS), immer schwarz auf weiß für jede Kamera.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('../vendor/qrcode.js'));
  else root.JQR = factory(root.qrcode);
})(typeof self !== 'undefined' ? self : this, function (qrcode) {
  const QUIET = 4; // Pflicht-Ruhezone in Modulen

  // Matrix der dunklen Module (Fehlerkorrektur M, Version automatisch)
  function matrix(text) {
    if (!/^[\x20-\x7e]*$/.test(text)) throw new Error('QR: nur ASCII-Text (URL muss kodiert sein)');
    const qr = qrcode(0, 'M');
    qr.addData(text, 'Byte');
    qr.make();
    const n = qr.getModuleCount();
    return Array.from({ length: n }, (_, r) => Array.from({ length: n }, (_, c) => qr.isDark(r, c)));
  }

  return { matrix, QUIET };
});
