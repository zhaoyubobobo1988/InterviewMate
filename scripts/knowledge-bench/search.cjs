// Chinese character bigrams plus alphanumeric tokens, ranked with BM25.
function tokens(text) {
  const words = text.toLowerCase().match(/[\p{Script=Han}]+|[a-z0-9_]+/gu) ?? [];
  return words.flatMap(word => /^[a-z0-9_]+$/.test(word) ? [word] :
    Array.from({ length: word.length - 1 }, (_, i) => word.slice(i, i + 2)));
}

function buildSearch(blocks) {
  const frequency = new Map();
  let length = 0;
  const documents = blocks.map(block => {
    const words = tokens(block.text);
    const counts = new Map();
    for (const word of words) counts.set(word, (counts.get(word) ?? 0) + 1);
    for (const word of counts.keys()) frequency.set(word, (frequency.get(word) ?? 0) + 1);
    length += words.length;
    return { block, counts, size: words.length };
  });
  const average = length / documents.length;
  return query => {
    const terms = new Set(tokens(query));
    const ranked = [];
    for (const { block, counts, size } of documents) {
      let score = 0;
      for (const term of terms) {
        const n = counts.get(term);
        if (!n) continue;
        const df = frequency.get(term);
        const idf = Math.log(1 + (documents.length - df + 0.5) / (df + 0.5));
        score += idf * n * 2.2 / (n + 1.2 * (0.25 + 0.75 * size / average));
      }
      if (score > 0) ranked.push({ block, score });
    }
    return ranked.sort((a, b) => b.score - a.score).slice(0, 4).map(item => item.block);
  };
}

module.exports = { buildSearch };
