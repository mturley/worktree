// UTF-8 byte capping for AppMessage strings.

var ELLIPSIS = '…';

function utf8Len(codePoint) {
  if (codePoint < 0x80) return 1;
  if (codePoint < 0x800) return 2;
  if (codePoint < 0x10000) return 3;
  return 4;
}

function byteLength(str) {
  var n = 0;
  for (var i = 0; i < str.length; i++) {
    var c = str.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < str.length) {
      var d = str.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) {
        n += 4;
        i++;
        continue;
      }
    }
    n += utf8Len(c);
  }
  return n;
}

// capBytes returns the longest prefix of str whose UTF-8 encoding fits in
// maxBytes. When it has to cut, the result ends in an ellipsis that counts
// toward the limit. It never cuts inside a surrogate pair.
function capBytes(str, maxBytes) {
  str = String(str == null ? '' : str);
  if (byteLength(str) <= maxBytes) {
    return str;
  }
  var budget = maxBytes - utf8Len(0x2026);
  var out = '';
  var used = 0;
  for (var i = 0; i < str.length; i++) {
    var c = str.charCodeAt(i);
    var unit = str.charAt(i);
    var size;
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < str.length &&
        str.charCodeAt(i + 1) >= 0xdc00 && str.charCodeAt(i + 1) <= 0xdfff) {
      unit += str.charAt(i + 1);
      size = 4;
      i++;
    } else {
      size = utf8Len(c);
    }
    if (used + size > budget) {
      break;
    }
    out += unit;
    used += size;
  }
  return out + ELLIPSIS;
}

module.exports = { capBytes: capBytes, byteLength: byteLength };
