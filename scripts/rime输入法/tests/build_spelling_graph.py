#!/usr/bin/env python3
"""Regenerate/check the compact DAFSA from the production pinyin lexicon only."""
import argparse
import re
from pathlib import Path

ASSET = Path(__file__).resolve().parents[1] / 'core' / 'rime' / 'CorrectionAsset.ts'
B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
BLOCK = re.compile(r'local FSA="([A-Za-z0-9+/]+)"\nlocal ROOT=(\d+)')

def encode(words):
    trie = {}
    for word in sorted(words):
        node = trie
        for c in word:
            node = node.setdefault(c, {})
        node['!'] = None
    registered, states = {}, []
    def minimize(node):
        sig = ('!' in node, tuple((c, minimize(child)) for c, child in sorted(node.items()) if c != '!'))
        if sig not in registered:
            registered[sig] = len(states)
            states.append(sig)
        return registered[sig]
    root = minimize(trie)
    offsets, pos = [], 1
    for _, children in states:
        offsets.append(pos if children else 0)
        pos += len(children)
    packed = []
    for _, children in states:
        for i, (c, child) in enumerate(children):
            edge = (offsets[child] << 7) | ((i+1 < len(children)) << 6) | (states[child][0] << 5) | (ord(c)-96)
            if edge >= 1 << 24:
                raise ValueError('spelling graph too large for 24-bit edges')
            packed.append(''.join(B64[(edge >> shift) & 63] for shift in (18, 12, 6, 0)))
    return ''.join(packed), offsets[root]

def all_words(data, root):
    def walk(node, prefix):
        while node:
            chars = data[(node-1)*4:node*4]
            edge = 0
            for c in chars: edge = edge*64+B64.index(c)
            spelling = prefix + chr(96+(edge&31))
            if edge & 32: yield spelling
            if edge >> 7: yield from walk(edge >> 7, spelling)
            if not edge & 64: break
            node += 1
    return set(walk(root, ''))

def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--write', action='store_true', help='update generated region instead of only checking it')
    args = ap.parse_args()
    text = ASSET.read_text()
    word_list = text[text.index('local DATA = {'):text.index('local SYLLABLE_DATA')]
    words = {s for s in re.findall(r'^([a-z]+)\|', word_list, re.M) if len(s) <= 18}
    blob, root = encode(words)
    assert all_words(blob, root) == words, 'packed spelling graph changed the accepted language'
    m = BLOCK.search(text)
    assert m is not None
    if args.write:
        ASSET.write_text(text[:m.start()] + 'local FSA="' + blob + '"\nlocal ROOT=' + str(root) + text[m.end():])
    elif (blob, str(root)) != m.groups():
        raise SystemExit('spelling graph is stale; run with --write')
    print(f'{len(words)} spellings, {len(blob)//4} packed transitions: OK')

if __name__ == '__main__':
    main()
