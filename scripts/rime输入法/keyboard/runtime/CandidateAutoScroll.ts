// Only suppress a redundant first-item request on systems that report
// user scroll phases. A view may be away from its first item after a
// manual scroll or a programmatic change to a different highlighted row.
export function createCandidateAutoScroll(trackUserScroll: boolean) {
  let anchoredAtFirst = false;
  return {
    invalidate() { anchoredAtFirst = false; },
    shouldScroll(highlightedIndex: number) {
      return !trackUserScroll || highlightedIndex !== 0 || !anchoredAtFirst;
    },
    didScroll(highlightedIndex: number) {
      anchoredAtFirst = highlightedIndex === 0;
    }
  };
}
