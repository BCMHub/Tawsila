# TAW-30 R-29: print every string of a Hermes bytecode file's Global String Table,
# one per line, from `hermesc -dump-bytecode <file.hbc>` on stdin.
# Hermes packs string storage without separators, so a regex over the raw .hbc can
# join neighbouring strings; this keeps each string's own boundaries.
# Entry lines: s<n>[ASCII|UTF-16, a..b]: value  or  i<n>[...] #HASH: value
# (b is -1 for the empty string). UTF-16 values are printed by hermesc as \xHH
# byte pairs (little endian); printable ASCII code units are decoded, others
# become "?". Fails closed (exit 3) unless the number of parsed entries equals
# the header's "String count".
function hexval(h,   i, c, v) {
  v = 0
  for (i = 1; i <= 2; i++) {
    c = index("0123456789ABCDEF", toupper(substr(h, i, 1))) - 1
    if (c < 0) return -1
    v = v * 16 + c
  }
  return v
}
function utf16(s,   out, i, lo, hi) {
  out = ""
  for (i = 1; i + 7 <= length(s); i += 8) {
    lo = hexval(substr(s, i + 2, 2)); hi = hexval(substr(s, i + 6, 2))
    out = out ((hi == 0 && lo >= 32 && lo < 127) ? sprintf("%c", lo) : "?")
  }
  return out
}
/^  String count: [0-9]+$/ { want = $3 }
/^Global String Table:$/ { t = 1; next }
t && /^[is][0-9]+\[(ASCII|UTF-16), [0-9]+\.\.-?[0-9]+\]( #[0-9A-F]+)?: / {
  u = ($0 ~ /^[is][0-9]+\[UTF-16/)
  v = $0
  sub(/^[is][0-9]+\[[^]]*\]( #[0-9A-F]+)?: /, "", v)
  print (u ? utf16(v) : v)
  n++
  next
}
t { t = 0; done = 1 }
END {
  if (want == "" || !(done || t) || n != want) {
    printf "hbc-strings: parsed %d of %s strings\n", n, (want == "" ? "?" : want) > "/dev/stderr"
    exit 3
  }
}
