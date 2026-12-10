/**
 * 字符级 diff。
 *
 * 用途：让用户看清「AI 到底改了我哪几个字」。
 * 为什么不用成熟库：只需要 LCS 这一件事，自己写 60 行，还能零依赖部署到 Pages。
 *
 * 实现要点：
 * 1. 先剥掉公共前后缀，绝大多数润色场景下矩阵会小一个数量级；
 * 2. 中间部分用 LCS 动态规划（Uint32Array 压平，避免二维数组开销）；
 * 3. 矩阵过大时（超长文本）退化为「中间整段替换」，保证不卡死页面。
 */

const MAX_MATRIX_CELLS = 4_000_000; // 约 2000 x 2000 字符

/** 合并相邻的同类型片段，让 diff 结果更短。 */
function merge(ops) {
  const out = [];
  for (const op of ops) {
    if (!op.text) continue;
    const last = out[out.length - 1];
    if (last && last.type === op.type) last.text += op.text;
    else out.push({ ...op });
  }
  return out;
}

export function diffChars(before, after) {
  const a = Array.from(String(before ?? ''));
  const b = Array.from(String(after ?? ''));

  if (a.length === 0 && b.length === 0) return [];
  if (a.length === 0) return [{ type: 'insert', text: b.join('') }];
  if (b.length === 0) return [{ type: 'delete', text: a.join('') }];

  // 1. 公共前缀
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix += 1;

  // 2. 公共后缀（不与前缀重叠）
  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const midA = a.slice(prefix, a.length - suffix);
  const midB = b.slice(prefix, b.length - suffix);

  const ops = [];
  if (prefix > 0) ops.push({ type: 'equal', text: a.slice(0, prefix).join('') });

  if (midA.length === 0) {
    ops.push({ type: 'insert', text: midB.join('') });
  } else if (midB.length === 0) {
    ops.push({ type: 'delete', text: midA.join('') });
  } else if (midA.length * midB.length > MAX_MATRIX_CELLS) {
    ops.push({ type: 'delete', text: midA.join('') });
    ops.push({ type: 'insert', text: midB.join('') });
  } else {
    ops.push(...lcsDiff(midA, midB));
  }

  if (suffix > 0) ops.push({ type: 'equal', text: a.slice(a.length - suffix).join('') });
  return merge(ops);
}

/** 标准 LCS 动态规划 + 回溯。 */
function lcsDiff(a, b) {
  const n = a.length;
  const m = b.length;
  const width = m + 1;
  const dp = new Uint32Array((n + 1) * width);

  for (let i = 1; i <= n; i += 1) {
    for (let j = 1; j <= m; j += 1) {
      dp[i * width + j] =
        a[i - 1] === b[j - 1]
          ? dp[(i - 1) * width + (j - 1)] + 1
          : Math.max(dp[(i - 1) * width + j], dp[i * width + (j - 1)]);
    }
  }

  const ops = [];
  let i = n;
  let j = m;
  while (i > 0 && j > 0) {
    if (a[i - 1] === b[j - 1]) {
      ops.push({ type: 'equal', text: a[i - 1] });
      i -= 1;
      j -= 1;
    } else if (dp[(i - 1) * width + j] >= dp[i * width + (j - 1)]) {
      ops.push({ type: 'delete', text: a[i - 1] });
      i -= 1;
    } else {
      ops.push({ type: 'insert', text: b[j - 1] });
      j -= 1;
    }
  }
  while (i > 0) {
    ops.push({ type: 'delete', text: a[i - 1] });
    i -= 1;
  }
  while (j > 0) {
    ops.push({ type: 'insert', text: b[j - 1] });
    j -= 1;
  }
  return ops.reverse();
}

/** 统计改动量，用于卡片上的「+12 −8」提示。 */
export function diffStats(ops) {
  let added = 0;
  let removed = 0;
  for (const op of ops) {
    const len = Array.from(op.text).length;
    if (op.type === 'insert') added += len;
    else if (op.type === 'delete') removed += len;
  }
  return { added, removed };
}
