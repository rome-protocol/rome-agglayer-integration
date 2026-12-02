#!/usr/bin/env python3
"""Generates text-vectors.json: the name and symbol vectors of the naming rules for control characters, from the
Unicode 16.0.0 character database (python's unicodedata must report 16.0.0). Run: python3 gen_text_vectors.py > text-vectors.json
A cross-check. The shared file is asset-naming/vectors.json (see SOURCE.md there)."""
import json
import sys
import unicodedata

assert unicodedata.unidata_version == "16.0.0", unicodedata.unidata_version


def utf8(cp):
    return "0x" + chr(cp).encode("utf-8").hex()


cps = [c for c in range(0x110000) if unicodedata.category(chr(c)) in ("Cc", "Cf")]
ranges = []
start = prev = cps[0]
for c in cps[1:]:
    if c != prev + 1:
        ranges.append([start, prev])
        start = c
    prev = c
ranges.append([start, prev])
assert len(cps) == 235 and len(ranges) == 23

refused, accepted = [], []
for lo, hi in ranges:
    for cp in {lo, hi}:
        refused.append({"cp": f"U+{cp:04X}", "utf8": utf8(cp)})
    for cp in (lo - 1, hi + 1):
        # the code point on each side: accepted unless it is itself in the table (an adjacent range), a surrogate or unassigned noise
        if cp in cps or 0xD800 <= cp <= 0xDFFF or cp < 0:
            continue
        accepted.append({"cp": f"U+{cp:04X}", "utf8": utf8(cp)})
# de-duplicate, keep order
seen = set()
refused = [r for r in refused if not (r["cp"] in seen or seen.add(r["cp"]))]
seen = set()
accepted = [a for a in accepted if not (a["cp"] in seen or seen.add(a["cp"]))]

bad = [
    # Bad UTF-8, as hex: a stray continuation byte, a sequence cut short at the end, an overlong form, a surrogate, above U+10FFFF.
    ("stray continuation byte", "80"),
    ("stray continuation byte after ascii", "6180"),
    ("2-byte lead cut short at the end", "61c3"),
    ("3-byte lead cut short at the end", "e282"),
    ("4-byte lead cut short at the end", "f09f98"),
    ("overlong 2-byte form (C0 80)", "c080"),
    ("overlong 2-byte form (C1 BF)", "c1bf"),
    ("overlong 3-byte form (E0 80 80)", "e08080"),
    ("overlong 4-byte form (F0 80 80 80)", "f0808080"),
    ("surrogate U+D800 (ED A0 80)", "eda080"),
    ("surrogate U+DFFF (ED BF BF)", "edbfbf"),
    ("above U+10FFFF (F4 90 80 80)", "f4908080"),
    ("F5 never starts a character", "f5808080"),
    ("FF never appears", "ff"),
    ("continuation byte missing in the middle of a 3-byte form", "e28261"),
]
# Valid text, accepted as a name and as a symbol: characters that look special and are not in the table.
valid = ["Tether USD", "wstETH", "NO_SYMBOLS", "NO_NAMES", "Ether\u00e9\u20ac \U0001f600", "\u4e2d\u6587\u4ee3\u5e01"]

# Flat arrays, so that Foundry, E1's tests (Solidity) and Solgate's (TypeScript) read it the same way. Parallel arrays share an index.
vectors = {
    "unicode": "16.0.0",
    "source": "python3 unicodedata, general categories Cc and Cf; the ranges of the naming rule for control characters",
    "codePointCount": len(cps),
    "rangesFlat": [x for r in ranges for x in r],  # lo, hi, lo, hi ... 23 ranges
    "refusedCodePoint": [r["cp"] for r in refused],  # the first and last of each range
    "refusedUtf8": [r["utf8"] for r in refused],
    "acceptedCodePoint": [a["cp"] for a in accepted],  # the code point on each side of each range, unless it is in the table
    "acceptedUtf8": [a["utf8"] for a in accepted],
    "badUtf8Why": [b[0] for b in bad],
    "badUtf8": ["0x" + b[1] for b in bad],
    "validText": valid,
    "validTextHex": ["0x" + t.encode("utf-8").hex() for t in valid],
    # The exact texts AggLayer gives a name or a symbol it could not read; an empty string is refused as well.
    "fallbackName": ["NO_NAME", "NOT_VALID_ENCODING"],
    "fallbackSymbol": ["NO_SYMBOL", "NOT_VALID_ENCODING"],
}
json.dump(vectors, sys.stdout, indent=1, ensure_ascii=True)
sys.stdout.write("\n")
