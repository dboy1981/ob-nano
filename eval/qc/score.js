// Compares what ob_inspect said about each sample with its label. Pure, so it can be tested without media.
const share = (n, of) => (of ? Math.round((n / of) * 1000) / 1000 : null);

// samples: [{ id, base, case, want, hard, allow }], results: [{ id, verdict, issues: [{ code }] }]
export function score(samples, results) {
  const byId = new Map(results.map(r => [r.id, r]));
  const codesOf = id => new Set((byId.get(id)?.issues || []).map(i => i.code));
  // A fault the good take already had is held against the good take only, not against everything made from it.
  const own = new Map(samples.filter(s => s.case === 'clean').map(s => [s.base, codesOf(s.id)]));
  const codes = {};
  const row = code => codes[code] ??= { wanted: 0, found: 0, wrong: 0 };
  const problems = [];
  const hard = { bad: 0, caught: 0, good: 0, wrong: 0 };
  for (const s of samples) {
    const result = byId.get(s.id);
    if (!result) throw new Error(`没有结果：${s.id}`);
    const got = codesOf(s.id);
    const isHard = result.verdict === 'hard_fail';
    if (s.hard) { hard.bad++; if (isHard) hard.caught++; else problems.push({ id: s.id, kind: 'missed_hard_fail', verdict: result.verdict }); }
    else { hard.good++; if (isHard) { hard.wrong++; problems.push({ id: s.id, kind: 'wrong_hard_fail', codes: [...got] }); } }
    if (s.want) {
      row(s.want).wanted++;
      if (got.has(s.want)) row(s.want).found++;
      else problems.push({ id: s.id, kind: 'missed', code: s.want, codes: [...got] });
    }
    const fair = new Set([s.want, ...(s.allow || []), ...(s.case === 'clean' ? [] : own.get(s.base) || [])]);
    for (const code of got) {
      if (fair.has(code)) continue;
      row(code).wrong++;
      problems.push({ id: s.id, kind: 'wrong_code', code });
    }
  }
  return {
    samples: samples.length,
    hardFail: { ...hard, missRate: share(hard.bad - hard.caught, hard.bad), falseRate: share(hard.wrong, hard.good) },
    codes: Object.fromEntries(Object.entries(codes).sort().map(([code, c]) => [code, { ...c, missRate: share(c.wanted - c.found, c.wanted), falseRate: share(c.wrong, samples.length - c.wanted) }])),
    problems
  };
}
