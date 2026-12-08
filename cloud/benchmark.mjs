// Preserve the public question IDs when building or validating a new upstream revision.
export function parseBenchmark(id, format, content) {
  return content.trimEnd().split(/\r?\n/).map((line, index) => {
    let text, answer;
    if (format === 'jsonl') {
      const row = JSON.parse(line);
      text = row.question;
      if (typeof row.answer === 'string' && row.answer.includes('####')) {
        answer = row.answer.split('####').at(-1).trim();
      }
    } else if (format === 'tsv') {
      const columns = line.split('\t');
      if (columns.length === 2) [text, answer] = columns;
    }
    if (typeof text !== 'string' || !text.trim() || !answer?.trim()) {
      throw Error('Missing question or reference answer in ' + id + ' at row ' + (index + 1));
    }
    return {id: id + '-' + String(index).padStart(4, '0'), text, answer};
  });
}
