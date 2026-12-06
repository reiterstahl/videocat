// Duplicados: two names that look alike, with the parts that differ marked, so a copy renamed
// ("(copia)", "-1", a date) is told apart at a glance. Names are split into words and the
// separators between them; the words the two names share, in order, stay plain.

export type NamePart = { text: string; differs: boolean };

const tokenPattern = /[^\s._\-()[\]{}]+|[\s._\-()[\]{}]+/g;

function tokens(name: string): string[] {
  return name.match(tokenPattern) ?? [];
}

// Longest common subsequence of the two token lists: which tokens of each one are shared.
function sharedTokens(left: string[], right: string[]): [boolean[], boolean[]] {
  const table = Array.from({ length: left.length + 1 }, () => new Array<number>(right.length + 1).fill(0));
  for (let i = left.length - 1; i >= 0; i -= 1) {
    for (let j = right.length - 1; j >= 0; j -= 1) {
      table[i][j] = left[i].toLowerCase() === right[j].toLowerCase() ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }
  const leftShared = new Array<boolean>(left.length).fill(false);
  const rightShared = new Array<boolean>(right.length).fill(false);
  let i = 0;
  let j = 0;
  while (i < left.length && j < right.length) {
    if (left[i].toLowerCase() === right[j].toLowerCase()) {
      leftShared[i] = true;
      rightShared[j] = true;
      i += 1;
      j += 1;
    } else if (table[i + 1][j] >= table[i][j + 1]) {
      i += 1;
    } else {
      j += 1;
    }
  }
  return [leftShared, rightShared];
}

function merge(parts: NamePart[]): NamePart[] {
  const merged: NamePart[] = [];
  for (const part of parts) {
    const last = merged[merged.length - 1];
    if (last && last.differs === part.differs) last.text += part.text;
    else merged.push({ ...part });
  }
  return merged;
}

// [name] split into plain and differing parts against [other]. When the two hardly share anything
// (less than half of the shorter one), nothing is marked: everything would be.
export function nameDifference(name: string, other: string): NamePart[] {
  if (!other || name === other) return [{ text: name, differs: false }];
  const mine = tokens(name);
  const theirs = tokens(other);
  const [mineShared] = sharedTokens(mine, theirs);
  const sharedLength = mine.reduce((sum, token, index) => sum + (mineShared[index] ? token.length : 0), 0);
  if (sharedLength < Math.min(name.length, other.length) / 2) return [{ text: name, differs: false }];
  // A separator between two shared words that only differs in the other name is not worth a mark.
  return merge(mine.map((text, index) => ({ text, differs: !mineShared[index] && /[^\s._\-()[\]{}]/.test(text) })));
}

// The name each file of a group is compared with: the first other file whose name differs.
export function comparisonName(name: string, names: string[]): string {
  return names.find((other) => other !== name) ?? "";
}
