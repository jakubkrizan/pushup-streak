// The reason check for a friend's report. A report needs a written reason. We cannot see the video here, so the check is
// honest about what it can know: is it a real, specific reason, does it agree with what the counter measured, and the
// more sure the counter was, the more specific the friend has to be. Returns { valid, why }.
export function judgeReport({ reason, note, count = 0, duration = 0, confidence = 'high' }) {
  const text = String(note || '').trim().replace(/\s+/g, ' ');
  const words = text ? text.split(' ') : [];
  if (text.length < 12 || words.length < 3) return { valid: false, why: 'The reason is too short. Say what you saw in at least a sentence.' };
  const letters = text.replace(/[^\p{L}]/gu, '');
  const vowels = (letters.match(/[aeiouyáäéíóôúýěůöüœ]/gi) || []).length;
  if (/(.)\1{4,}/.test(text) || new Set(text.toLowerCase()).size < 6 || letters.length < text.length * 0.5 || vowels < letters.length * 0.2 || new Set(words.map((w) => w.toLowerCase())).size < Math.min(3, words.length))
    return { valid: false, why: 'That does not read like a real reason.' };
  const nums = (text.match(/\d+/g) || []).map(Number);
  if (reason === 'count' && nums.length) {
    if (nums.every((n) => n >= count)) return { valid: false, why: `You wrote ${Math.max(...nums)}, but the app counted ${count}. A "fewer reps" report has to name a smaller number.` };
    return { valid: true, why: `You counted fewer than the ${count} the app found.` };
  }
  if (reason === 'cut' && duration > 0 && count > 0 && duration / count < 0.7)
    return { valid: true, why: `${count} push-ups in ${duration.toFixed(1)} seconds is under 0.7 s each, so the video may be sped up.` };
  const need = confidence === 'high' ? { len: 30, words: 6 } : { len: 15, words: 3 };
  if (text.length < need.len || words.length < need.words)
    return { valid: false, why: confidence === 'high' ? 'The app was very sure about this video, so the reason has to be more specific: what exactly did you see, and where in the video?' : 'Add a little more detail about what you saw.' };
  return { valid: true, why: confidence === 'high' ? 'A specific reason against a confident count. The video does not count.' : 'The app was not sure either, and your reason is specific. The video does not count.' };
}
