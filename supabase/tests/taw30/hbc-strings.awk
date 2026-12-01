# TAW-30 R-29: print every string of a Hermes bytecode file's Global String Table,
# one per line, from `hermesc -dump-bytecode <file.hbc>` on stdin.
# Hermes packs string storage without separators, so a regex over the raw .hbc can
# join neighbouring strings; this keeps each string's own boundaries.
# Entry lines: s<n>[ASCII|UTF-16, a..b]: value  or  i<n>[...] #HASH: value
# (b is -1 for the empty string). UTF-16 values are printed by hermesc as \xHH
# byte pairs (little endian); printable ASCII code units are decoded, others
# become "?". A UTF-16 payload must be exactly (b - a + 1) valid \xHH bytes, an
# even number. ASCII values print control bytes as \xHH but backslashes as is,
# so an ASCII payload of printed length L with E \xHH-shaped runs must declare a
# width W between L - 3E and L with (L - W) a multiple of 3 (each escape is
# 4 printed characters for 1 byte). Entry ids (s<n>/i<n> share one sequence) must run
# 0, 1, 2, ... Fails closed (exit 3) on a malformed or out-of-sequence entry, on
# any other line inside the table, on a blank line right after the terminator, on
# an entry-shaped line outside the table, on a repeated "String count" or table header,
# on a table before the count, unless exactly one table ends with a blank line
# and the number of parsed entries equals the header's "String count".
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
/^  String count: [0-9]+$/ { if (want != "") { bad = 1; exit 3 } want = $3; next }
/^Global String Table:$/ { if (want == "" || tables++) { bad = 1; exit 3 } t = 1; next }
t && /^[is][0-9]+\[(ASCII|UTF-16), [0-9]+\.\.-?[0-9]+\]( #[0-9A-F]+)?: / {
  id = $0; sub(/\[.*$/, "", id)
  if (substr(id, 2) + 0 != n || substr(id, 2) !~ /^(0|[1-9][0-9]*)$/) { bad = 1; exit 3 }
  u = ($0 ~ /^[is][0-9]+\[UTF-16/)
  v = $0
  sub(/^[is][0-9]+\[[^]]*\]( #[0-9A-F]+)?: /, "", v)
  if (u) {
    r = $0; sub(/^[is][0-9]+\[UTF-16, /, "", r); sub(/\].*$/, "", r)
    split(r, ab, /\.\./); bytes = ab[2] - ab[1] + 1
    if (bytes < 0 || bytes % 2 != 0 || length(v) != 4 * bytes || v !~ /^(\\x[0-9A-Fa-f][0-9A-Fa-f])*$/) { bad = 1; exit 3 }
  } else {
    r = $0; sub(/^[is][0-9]+\[ASCII, /, "", r); sub(/\].*$/, "", r)
    split(r, ab, /\.\./); bytes = ab[2] - ab[1] + 1
    x = v; e = gsub(/\\x[0-9A-Fa-f][0-9A-Fa-f]/, "&", x)
    if (bytes < 0 || bytes > length(v) || bytes < length(v) - 3 * e || (length(v) - bytes) % 3 != 0) { bad = 1; exit 3 }
  }
  print (u ? utf16(v) : v)
  n++
  next
}
t && $0 == "" { t = 0; done++; after = 1; next }
after { after = 0; if ($0 == "") { bad = 1; exit 3 } }
!t && /^[is][0-9]+\[(ASCII|UTF-16), / { bad = 1; exit 3 }
t { bad = 1; exit 3 }
END {
  if (bad || want == "" || tables != 1 || done != 1 || n != want) {
    printf "hbc-strings: parsed %d of %s strings\n", n, (want == "" ? "?" : want) > "/dev/stderr"
    exit 3
  }
}
